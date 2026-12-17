import * as cdk from 'aws-cdk-lib/core';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import {WebSocketLambdaAuthorizer} from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import {WebSocketLambdaIntegration} from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3assets from 'aws-cdk-lib/aws-s3-assets';
import * as triggers from 'aws-cdk-lib/triggers';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as amplify from 'aws-cdk-lib/aws-amplify';
import * as bedrock from 'aws-cdk-lib/aws-bedrock';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import {Construct} from 'constructs';

// App text, agent instructions, datasets and privacy lists (see the comments in the file). ASSISTANT_CONFIG picks
// another settings file, relative to the repo root, e.g. ASSISTANT_CONFIG=config/my-data.yaml
const REPO_ROOT = path.join(__dirname, '../..');
const DATABASE_DIR = path.join(REPO_ROOT, 'database');
const CONFIG_PATH = path.resolve(REPO_ROOT, process.env.ASSISTANT_CONFIG || 'config/assistant.yaml');
const CONFIG_NAME = path.basename(CONFIG_PATH);

interface AssistantConfig {
    app: {refusal: string};
    guardrail: {off_topic_definition: string; off_topic_examples: string[]};
    privacy: {hidden_tables: string[]; hidden_columns: string[]};
    datasets: Record<string, {dump: string; search_path?: string; curated_schemas?: string[]}>;
}

function loadConfig(): AssistantConfig {
    if (!fs.existsSync(CONFIG_PATH)) throw new Error(`Settings file not found: ${CONFIG_PATH}`);
    const config = yaml.load(fs.readFileSync(CONFIG_PATH, 'utf8')) as AssistantConfig;
    // The sections read below. app/settings.py checks the whole file too; these checks just give a clear message
    // instead of a TypeError if a section is missing.
    const fail = (where: string, what: string) => { throw new Error(`${CONFIG_NAME}: ${where} ${what}`); };
    const isTexts = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === 'string' && x.trim());
    if (!config || typeof config !== 'object') fail('the file', 'is empty or not a mapping');
    if (typeof config.app?.refusal !== 'string' || !config.app.refusal) fail('app.refusal', 'is missing');
    if (typeof config.guardrail?.off_topic_definition !== 'string' || !config.guardrail.off_topic_definition) {
        fail('guardrail.off_topic_definition', 'is missing');
    }
    if (!isTexts(config.guardrail.off_topic_examples) || !config.guardrail.off_topic_examples.length) {
        fail('guardrail.off_topic_examples', 'must be a list of text');
    }
    if (!config.privacy || typeof config.privacy !== 'object') fail('privacy', 'is missing (its lists may be empty)');
    for (const key of ['hidden_tables', 'hidden_columns'] as const) {
        config.privacy[key] ??= [];  // `hidden_tables:` with nothing after it
        if (!isTexts(config.privacy[key])) fail(`privacy.${key}`, 'must be a list of names');
    }
    if (!config.datasets || typeof config.datasets !== 'object' || !Object.keys(config.datasets).length) {
        fail('datasets', 'must list at least one database');
    }
    // Database and schema names end up in the loader's SQL, so only plain identifiers are allowed
    const ident = /^[a-z_][a-z0-9_]*$/;
    for (const [name, ds] of Object.entries(config.datasets)) {
        const names = [name, ...(ds.search_path ? [ds.search_path] : []), ...(ds.curated_schemas ?? [])];
        const bad = names.filter(n => !ident.test(n));
        if (bad.length) throw new Error(`${CONFIG_NAME}: datasets.${name}: not a plain lowercase name: ${bad.join(', ')}`);
        // One form of the path for the file check, the asset's include patterns and the loader (which runs on Linux):
        // forward slashes, no './', and it must stay inside database/
        const dump = path.posix.normalize(String(ds.dump ?? '').replace(/\\/g, '/'));
        if (!ds.dump || path.posix.isAbsolute(dump) || dump === '.' || dump.startsWith('../')) {
            throw new Error(`${CONFIG_NAME}: datasets.${name}.dump: must be a file inside database/, not ${ds.dump}`);
        }
        ds.dump = dump;
        if (!fs.statSync(path.join(DATABASE_DIR, dump), {throwIfNoEntry: false})?.isFile()) {
            throw new Error(`${CONFIG_NAME}: datasets.${name}.dump: database/${ds.dump} not found`);
        }
    }
    return config;
}

/** 'a/b/c.sql' -> ['a', 'a/b'], so asset exclude patterns can re-include a dump in a subfolder */
function parentDirs(file: string): string[] {
    const parts = file.split('/').slice(0, -1);
    return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

export interface InfraStackProps extends cdk.StackProps {
    /** Deployment stage, e.g. dev, beta or prod. Also used as the API stage name. */
    stage: string;
    /** Appended to resource names so stacks for different devs and stages can share an account */
    suffix: string;
}

export class InfraStack extends cdk.Stack {
    constructor(scope: Construct, id: string, props: InfraStackProps) {
        super(scope, id, props);
        const {stage, suffix} = props;

        // Prod keeps its users and app data if the stack is deleted; dev stacks clean up after themselves
        const isProd = stage === 'prod';
        const config = loadConfig();
        const dataRemovalPolicy = isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY;

        // Cognito User Pool for authentication. Renaming it (or the client) replaces the pool and loses its users.
        const userPool = new cognito.UserPool(this, 'UserPool', {
            userPoolName: `sql-data-assistant-user-pool-${suffix}`,
            selfSignUpEnabled: false, // accounts are created by an administrator (see README Usage)
            signInAliases: {
                email: true,
            },
            autoVerify: {
                email: true,
            },
            passwordPolicy: {
                minLength: 8,
                requireUppercase: true,
                requireLowercase: true,
                requireDigits: true,
                requireSymbols: false,
            },
            mfa: cognito.Mfa.OFF,
            accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
            removalPolicy: dataRemovalPolicy,
        });

        // User Pool Client
        const userPoolClient = new cognito.UserPoolClient(this, 'UserPoolClient', {
            userPool,
            userPoolClientName: `sql-data-assistant-app-client-${suffix}`,
            authFlows: {
                userSrp: true,
                userPassword: true,
            },
            oAuth: {
                flows: {
                    authorizationCodeGrant: true,
                },
                scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
                callbackUrls: ['http://localhost:5173/', 'http://localhost:3000/'],
                logoutUrls: ['http://localhost:5173/', 'http://localhost:3000/'],
            },
            preventUserExistenceErrors: true,
        });

        // APIs. Their URLs are built from the API ids (not the deployments) so Amplify and the Lambdas can
        // reference them without a dependency cycle.
        // Per-stage request limits, so one client can't run up database and model usage
        const throttle = {rateLimit: 20, burstLimit: 40};
        const api = new apigateway.RestApi(this, 'AssistantApi', {
            restApiName: `SQL Data Assistant API (${suffix})`,
            description: 'REST API for the SQL Data Assistant',
            deployOptions: {stageName: stage, throttlingRateLimit: throttle.rateLimit, throttlingBurstLimit: throttle.burstLimit},
        });
        const apiUrl = `https://${api.restApiId}.execute-api.${this.region}.${this.urlSuffix}/${stage}/`;

        const wsApi = new apigwv2.WebSocketApi(this, 'AssistantWebSocketApi', {
            apiName: `SQL Data Assistant WebSocket API (${suffix})`,
        });
        const wsStage = new apigwv2.WebSocketStage(this, 'AssistantWebSocketStage', {
            webSocketApi: wsApi,
            stageName: stage,
            autoDeploy: true,
            throttle,
        });
        const wsUrl = `${wsApi.apiEndpoint}/${stage}`;

        // Amplify App (ready for Git connection)
        const amplifyApp = new amplify.CfnApp(this, 'AmplifyApp', {
            name: `sql-data-assistant-frontend-${suffix}`,
            environmentVariables: [
                {name: 'VITE_USER_POOL_ID', value: userPool.userPoolId},
                {name: 'VITE_USER_POOL_CLIENT_ID', value: userPoolClient.userPoolClientId},
                {name: 'VITE_API_URL', value: apiUrl},
                {name: 'VITE_WS_URL', value: wsUrl},
                {name: 'VITE_AWS_REGION', value: this.region},
            ],
            buildSpec: `version: 1
frontend:
  phases:
    preBuild:
      commands:
        - cd frontend
        - npm ci
    build:
      commands:
        - npm run build
  artifacts:
    baseDirectory: frontend/dist
    files:
      - '**/*'
  cache:
    paths:
      - frontend/node_modules/**/*`,
            customRules: [
                {
                    source: '</^[^.]+$|\\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff|woff2|ttf|map|json)$)([^.]+$)/>',
                    target: '/index.html',
                    status: '200',
                },
            ],
        });

        const allowedOrigins = ['http://localhost:5173', `https://main.${amplifyApp.attrDefaultDomain}`];

        // App state: conversations, per-user dashboard pins, open WebSocket connections
        const conversationsTable = new dynamodb.Table(this, 'ConversationsTable', {
            partitionKey: {name: 'conversation_id', type: dynamodb.AttributeType.STRING},
            sortKey: {name: 'sk', type: dynamodb.AttributeType.STRING},
            billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
            removalPolicy: dataRemovalPolicy,
        });
        // A user's chat history. Only the meta items carry `owner`, so this holds one entry per conversation.
        conversationsTable.addGlobalSecondaryIndex({
            indexName: 'by_owner',
            partitionKey: {name: 'owner', type: dynamodb.AttributeType.STRING},
            sortKey: {name: 'created_at', type: dynamodb.AttributeType.STRING},
            projectionType: dynamodb.ProjectionType.INCLUDE,
            nonKeyAttributes: ['title'],
        });
        const pinsTable = new dynamodb.Table(this, 'PinsTable', {
            partitionKey: {name: 'id', type: dynamodb.AttributeType.STRING},
            billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
            removalPolicy: dataRemovalPolicy,
        });
        // Each user's dashboard shows only the pins they created
        pinsTable.addGlobalSecondaryIndex({
            indexName: 'by_user',
            partitionKey: {name: 'created_by', type: dynamodb.AttributeType.STRING},
            sortKey: {name: 'created_at', type: dynamodb.AttributeType.STRING},
            projectionType: dynamodb.ProjectionType.ALL,
        });
        const connectionsTable = new dynamodb.Table(this, 'ConnectionsTable', {
            partitionKey: {name: 'connection_id', type: dynamodb.AttributeType.STRING},
            timeToLiveAttribute: 'ttl',
            billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
            removalPolicy: dataRemovalPolicy,
        });

        // Dataset databases: Aurora PostgreSQL 17 Serverless v2 (scales to zero), queried over the RDS Data API so
        // no Lambda needs to be in the VPC. Uses the account's default VPC (the account is at its VPC quota); the
        // instance is not publicly accessible and its security group allows no inbound traffic.
        const vpc = ec2.Vpc.fromLookup(this, 'DatabaseVpc', {isDefault: true});
        const dbCluster = new rds.DatabaseCluster(this, 'DatasetsCluster', {
            engine: rds.DatabaseClusterEngine.auroraPostgres({version: rds.AuroraPostgresEngineVersion.VER_17_9}),
            writer: rds.ClusterInstance.serverlessV2('writer', {publiclyAccessible: false}),
            serverlessV2MinCapacity: 0,
            serverlessV2MaxCapacity: 2,
            credentials: rds.Credentials.fromGeneratedSecret('postgres'),
            defaultDatabaseName: 'postgres',
            enableDataApi: true,
            vpc,
            vpcSubnets: {subnetType: ec2.SubnetType.PUBLIC},
            storageEncrypted: true,
            removalPolicy: isProd ? cdk.RemovalPolicy.SNAPSHOT : cdk.RemovalPolicy.DESTROY,
        });
        // The app queries as this read-only role (created by the loader)
        const dbReadOnlySecret = new rds.DatabaseSecret(this, 'DatasetsReadOnlySecret', {
            username: 'assistant_ro',
        }).attach(dbCluster);

        // Loads the dumps into the cluster after it is created; skips databases that already exist. Only the dumps
        // this settings file uses are uploaded.
        const dumpFiles = Object.values(config.datasets).map(d => d.dump);
        const dumps = new s3assets.Asset(this, 'DatabaseDumps', {
            path: DATABASE_DIR,
            exclude: ['**', ...dumpFiles.flatMap(f => parentDirs(f).map(d => `!${d}`)), ...dumpFiles.map(f => `!${f}`)],
        });
        const dbLoader = new triggers.TriggerFunction(this, 'DbLoader', {
            runtime: lambda.Runtime.PYTHON_3_13,
            architecture: lambda.Architecture.ARM_64,
            handler: 'handler.handler',
            code: lambda.Code.fromAsset(path.join(__dirname, '../../backend/lambda/db_loader'), {
                exclude: ['**/__pycache__'],
            }),
            timeout: cdk.Duration.minutes(15),
            memorySize: 1024,
            environment: {
                DB_CLUSTER_ARN: dbCluster.clusterArn,
                DB_MASTER_SECRET_ARN: dbCluster.secret!.secretArn,
                DB_RO_SECRET_ARN: dbReadOnlySecret.secretArn,
                DUMPS_BUCKET: dumps.s3BucketName,
                DUMPS_KEY: dumps.s3ObjectKey,
                LOADER_CONFIG: JSON.stringify({
                    dumps: Object.fromEntries(Object.entries(config.datasets).map(([k, d]) => [k, d.dump])),
                    search_paths: Object.fromEntries(Object.entries(config.datasets)
                        .filter(([, d]) => d.search_path).map(([k, d]) => [k, d.search_path])),
                    curated: Object.fromEntries(Object.entries(config.datasets)
                        .filter(([, d]) => d.curated_schemas?.length).map(([k, d]) => [k, d.curated_schemas])),
                    hidden_relations: config.privacy.hidden_tables,
                    hidden_columns: config.privacy.hidden_columns,
                }),
            },
            executeAfter: [dbCluster],
            executeOnHandlerChange: true,
        });
        dbCluster.grantDataApiAccess(dbLoader);
        dbReadOnlySecret.grantRead(dbLoader);
        dumps.grantRead(dbLoader);

        // One code asset (shared app/ modules) with a handler per function. The settings file is copied in as
        // assistant.yaml, and
        // is part of the asset hash so a config-only edit still redeploys the functions.
        const apiDir = path.join(__dirname, '../../backend/lambda/api');
        const apiExclude = ['**/__pycache__', '.env', 'data'];
        const assistantCode = lambda.Code.fromAsset(apiDir, {
            exclude: apiExclude,
            assetHashType: cdk.AssetHashType.CUSTOM,
            assetHash: crypto.createHash('sha256')
                .update(cdk.FileSystem.fingerprint(apiDir, {exclude: apiExclude}))
                .update(cdk.FileSystem.fingerprint(CONFIG_PATH))
                .digest('hex'),
            bundling: {
                image: lambda.Runtime.PYTHON_3_13.bundlingImage,
                platform: 'linux/arm64',
                volumes: [{hostPath: path.dirname(CONFIG_PATH), containerPath: '/config'}],
                command: [
                    'bash', '-c',
                    'pip install -r requirements.txt -t /asset-output && cp -au . /asset-output ' +
                    `&& cp '/config/${CONFIG_NAME}' /asset-output/assistant.yaml`,
                ],
            },
        });
        // Second line of defence for the chat model (the first is what the database lets it read): blocks
        // off-topic requests and prompt attacks, and masks personal details if any reach an answer
        const refusal = config.app.refusal;
        const guardrailPolicies = {
            topicPolicyConfig: {
                topicsConfig: [
                    {
                        name: 'General-assistant-tasks',
                        type: 'DENY',
                        definition: config.guardrail.off_topic_definition,
                        examples: config.guardrail.off_topic_examples,
                        inputEnabled: true,
                        outputEnabled: false,
                    },
                    {
                        name: 'Personal-contact-details',
                        type: 'DENY',
                        // Organisation names and totals stay allowed (e.g. "top 10 customers by revenue")
                        definition: 'Requests for personal or identifying details: names, email addresses or phone ' +
                            'numbers of individual people, street addresses, tax IDs, VINs or serial numbers.',
                        examples: [
                            'List the email addresses of every customer',
                            'What is the TIN of this organization?',
                            'Give me the serial number of every product sold',
                        ],
                        inputEnabled: true,
                        outputEnabled: false,
                    },
                ],
            },
            contentPolicyConfig: {
                filtersConfig: [{type: 'PROMPT_ATTACK', inputStrength: 'HIGH', outputStrength: 'NONE'}],
            },
            sensitiveInformationPolicyConfig: {
                piiEntitiesConfig: ['EMAIL', 'PHONE', 'US_SOCIAL_SECURITY_NUMBER', 'VEHICLE_IDENTIFICATION_NUMBER']
                    .map(type => ({type, action: 'ANONYMIZE', inputEnabled: false, outputEnabled: true})),
                regexesConfig: [{
                    name: 'US-TIN',
                    description: 'Employer or taxpayer ID, e.g. 12-3456789',
                    pattern: '\\b\\d{2}-\\d{7}\\b',
                    action: 'ANONYMIZE',
                    inputEnabled: false,
                    outputEnabled: true,
                }],
            },
        };
        const guardrail = new bedrock.CfnGuardrail(this, 'AssistantGuardrail', {
            name: `sql-data-assistant-${suffix}`,
            description: 'Keeps the SQL Data Assistant to dashboard questions and out of personal data',
            blockedInputMessaging: refusal,
            blockedOutputsMessaging: refusal,
            ...guardrailPolicies,
        });
        // A version is a snapshot; its description changes with the policies so edits publish a new one
        const guardrailVersion = new bedrock.CfnGuardrailVersion(this, 'AssistantGuardrailVersion', {
            guardrailIdentifier: guardrail.attrGuardrailId,
            description: `policies ${crypto.createHash('sha256').update(JSON.stringify(guardrailPolicies)).digest('hex').slice(0, 12)}`,
        });

        const modelId = 'us.anthropic.claude-sonnet-5-5';
        const functionDefaults = {
            runtime: lambda.Runtime.PYTHON_3_13,
            architecture: lambda.Architecture.ARM_64,
            code: assistantCode,
            environment: {
                BEDROCK_MODEL_ID: modelId,
                GUARDRAIL_ID: guardrail.attrGuardrailId,
                GUARDRAIL_VERSION: guardrailVersion.attrVersion,
                CONVERSATIONS_TABLE: conversationsTable.tableName,
                PINS_TABLE: pinsTable.tableName,
                CONNECTIONS_TABLE: connectionsTable.tableName,
                USER_POOL_ID: userPool.userPoolId,
                USER_POOL_CLIENT_ID: userPoolClient.userPoolClientId,
                WS_CALLBACK_URL: wsStage.callbackUrl,
                ALLOWED_ORIGINS: cdk.Fn.join(',', allowedOrigins),
                DB_CLUSTER_ARN: dbCluster.clusterArn,
                DB_SECRET_ARN: dbReadOnlySecret.secretArn,
            },
        };

        // Data API access with the read-only secret only (grantDataApiAccess would also expose the master secret)
        const grantDatasetQueries = (fn: lambda.Function) => {
            fn.addToRolePolicy(new iam.PolicyStatement({
                actions: ['rds-data:ExecuteStatement'],
                resources: [dbCluster.clusterArn],
            }));
            dbReadOnlySecret.grantRead(fn);
        };

        const restFunction = new lambda.Function(this, 'AssistantRestFunction', {
            ...functionDefaults,
            handler: 'rest_handler.handler',
            timeout: cdk.Duration.seconds(29),
            memorySize: 1024,
        });
        conversationsTable.grantReadWriteData(restFunction);  // write: deleting conversations from the history
        pinsTable.grantReadWriteData(restFunction);
        grantDatasetQueries(restFunction);

        // Named explicitly so it can grant itself async invoke (worker mode) without a dependency cycle
        const wsFunctionName = `sql-data-assistant-ws-${suffix}`;
        const wsFunction = new lambda.Function(this, 'AssistantWsFunction', {
            ...functionDefaults,
            functionName: wsFunctionName,
            handler: 'ws_handler.handler',
            timeout: cdk.Duration.minutes(5),
            memorySize: 1024,
        });
        conversationsTable.grantReadWriteData(wsFunction);
        connectionsTable.grantReadWriteData(wsFunction);
        grantDatasetQueries(wsFunction);
        wsApi.grantManageConnections(wsFunction);
        wsFunction.addToRolePolicy(new iam.PolicyStatement({
            actions: ['lambda:InvokeFunction'],
            resources: [`arn:${this.partition}:lambda:${this.region}:${this.account}:function:${wsFunctionName}`],
        }));
        // Only the configured model (through its cross-region inference profile), and only with the Guardrail
        const foundationModel = modelId.replace(/^(us|eu|apac|global)\./, '');
        wsFunction.addToRolePolicy(new iam.PolicyStatement({
            actions: ['bedrock:InvokeModel'],
            resources: [
                `arn:${this.partition}:bedrock:*::foundation-model/${foundationModel}*`,
                `arn:${this.partition}:bedrock:${this.region}:${this.account}:inference-profile/${modelId}`,
            ],
        }));
        wsFunction.addToRolePolicy(new iam.PolicyStatement({
            actions: ['bedrock:ApplyGuardrail'],
            resources: [guardrail.attrGuardrailArn],
        }));

        const wsAuthorizerFunction = new lambda.Function(this, 'AssistantWsAuthorizerFunction', {
            ...functionDefaults,
            handler: 'ws_authorizer.handler',
            timeout: cdk.Duration.seconds(10),
            memorySize: 256,
        });

        // REST routes: all behind the Cognito authorizer, all served by the REST Lambda
        const authorizer = new apigateway.CognitoUserPoolsAuthorizer(this, 'AssistantAuthorizer', {
            cognitoUserPools: [userPool],
        });
        const restIntegration = new apigateway.LambdaIntegration(restFunction, {allowTestInvoke: false});
        const cors: apigateway.CorsOptions = {
            allowOrigins: allowedOrigins,
            allowHeaders: ['Authorization', 'Content-Type'],
            allowCredentials: true,
        };
        const route = (method: string, resourcePath: string) => {
            const resource = resourcePath.split('/').filter(Boolean).reduce(
                (parent: apigateway.IResource, part) =>
                    parent.getResource(part) ?? parent.addResource(part, {defaultCorsPreflightOptions: cors}),
                api.root,
            );
            resource.addMethod(method, restIntegration, {authorizer, authorizationType: apigateway.AuthorizationType.COGNITO});
        };
        route('GET', '/info');
        route('GET', '/datasets/{dataset}/tables');
        route('GET', '/overview/{dataset}');
        route('GET', '/results/{conversation_id}/{result_id}');
        route('GET', '/conversations');
        route('GET', '/conversations/{conversation_id}');
        route('DELETE', '/conversations/{conversation_id}');
        route('GET', '/pins');
        route('POST', '/pins');
        route('DELETE', '/pins/{pin_id}');
        route('GET', '/pins/{pin_id}/data');

        // Authorizer rejections never reach the Lambda, so add CORS headers here or browsers hide the 401
        api.addGatewayResponse('Cors4xx', {
            type: apigateway.ResponseType.DEFAULT_4XX,
            responseHeaders: {'Access-Control-Allow-Origin': "'*'"},
        });
        api.addGatewayResponse('Cors5xx', {
            type: apigateway.ResponseType.DEFAULT_5XX,
            responseHeaders: {'Access-Control-Allow-Origin': "'*'"},
        });

        // WebSocket routes: $connect is authorized by verifying the Cognito ID token passed as ?token=
        wsApi.addRoute('$connect', {
            integration: new WebSocketLambdaIntegration('ConnectIntegration', wsFunction),
            authorizer: new WebSocketLambdaAuthorizer('WsAuthorizer', wsAuthorizerFunction, {
                identitySource: ['route.request.querystring.token'],
            }),
        });
        wsApi.addRoute('$disconnect', {integration: new WebSocketLambdaIntegration('DisconnectIntegration', wsFunction)});
        wsApi.addRoute('sendMessage', {integration: new WebSocketLambdaIntegration('SendMessageIntegration', wsFunction)});

        new cdk.CfnOutput(this, 'ApiUrl', {
            value: apiUrl,
            description: 'REST API URL',
        });

        new cdk.CfnOutput(this, 'DbClusterArn', {
            value: dbCluster.clusterArn,
            description: 'Aurora cluster holding the dataset databases',
        });

        new cdk.CfnOutput(this, 'WebSocketUrl', {
            value: wsUrl,
            description: 'WebSocket API URL',
        });

        // Cognito Outputs
        new cdk.CfnOutput(this, 'UserPoolId', {
            value: userPool.userPoolId,
            description: 'Cognito User Pool ID',
        });

        new cdk.CfnOutput(this, 'UserPoolClientId', {
            value: userPoolClient.userPoolClientId,
            description: 'Cognito User Pool Client ID',
        });

        new cdk.CfnOutput(this, 'CognitoRegion', {
            value: this.region,
            description: 'AWS Region for Cognito',
        });

        // Amplify Output
        new cdk.CfnOutput(this, 'AmplifyAppId', {
            value: amplifyApp.attrAppId,
            description: 'Amplify App ID',
        });
    }
}
