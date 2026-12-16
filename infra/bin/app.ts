#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import {InfraStack} from '../lib/infra-stack';

const app = new cdk.App();

// Pass with: cdk deploy -c stage=dev -c devName=yourname (devName is not needed for prod)
const stage = app.node.tryGetContext('stage') as string | undefined;
const devName = app.node.tryGetContext('devName') as string | undefined;
const isProd = stage === 'prod';

if (!stage || (!isProd && !devName)) {
    throw new Error(
        `Provide a stage and dev name: cdk deploy -c stage=dev|beta|prod -c devName=yourname ` +
        `(got stage=${stage ?? '<missing>'}, devName=${devName ?? '<missing>'})`,
    );
}
// Used in stack, Lambda and API names, so letters, digits and hyphens only
for (const value of [stage, devName]) {
    if (value !== undefined && !/^[A-Za-z0-9-]+$/.test(value)) {
        throw new Error(`Invalid stage or devName '${value}': use letters, digits and hyphens only`);
    }
}

// e.g. SqlDataAssistantStack-prod, SqlDataAssistantStack-alex-dev. Renaming the stack ID later would make
// CloudFormation create a new stack instead of updating the existing one.
const suffix = isProd ? stage : `${devName}-${stage}`;

new InfraStack(app, `SqlDataAssistantStack-${suffix}`, {
    env: {
        account: process.env.CDK_DEFAULT_ACCOUNT,
        region: process.env.CDK_DEFAULT_REGION || 'us-east-1',
    },
    description: `SQL Data Assistant (${suffix})`,
    stage,
    suffix,
});
