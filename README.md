# SQL Data Assistant

| Index                         | Description                                         |
|:------------------------------|:----------------------------------------------------|
| [Overview](#overview)         | See what this project does and its key capabilities |
| [Demo](#demo)                 | View the demo video                                 |
| [Description](#description)   | Learn about the problem and our approach            |
| [Architecture](#architecture) | View the system architecture diagram                |
| [Tech Stack](#tech-stack)     | Technologies and services used                      |
| [Deployment](#deployment)     | How to install and deploy the solution              |
| [Usage](#usage)               | How to use the application                          |
| [Costs](#costs)               | Estimated AWS costs for running the solution        |
| [Credits](#credits)           | Meet the team behind this project                   |
| [License](#license)           | See the project's license information               |
| [Disclaimers](#disclaimers)   | Important legal disclaimers                         |

---

# Overview

**SQL Data Assistant** is a web app that lets people get answers from their organization's databases by asking
questions in plain English. It's built for staff who need the data but don't write SQL or know how the tables are set
up. The assistant runs on Claude through Amazon Bedrock, writes the query for you and shows the results as a chart
with a short explanation.

**Key capabilities include:**

- **Plain-English questions**: Ask something like you would ask a coworker and get back a chart, a summary and the
  data it came from.
- **Follow-up help**: If a question is unclear, the assistant asks what you meant. After each answer it suggests
  what to look at next.
- **Read-only access**: The assistant can look at data but can't change or delete it, and sensitive fields can be
  hidden from it entirely.
- **Dashboards**: Pin any chart to your own dashboard and it stays up to date as the data changes.
- **Exports**: Download results as CSV or PDF to share or use somewhere else.

The app isn't tied to one dataset. You can load your own databases into it, and the [Deployment](#deployment) section
explains how.

---

# Demo

Embed a demo video of the working application here. Upload the video as a GitHub asset and paste the generated link.

```
https://github.com/[org]/[repo]/assets/[asset-id]
```

> If a live demo or recorded walkthrough is not available yet, note it as "Coming soon" and update before publishing.

---

# Description

## Problem Statement

Getting answers out of a database usually means writing queries in SQL and knowing how the database is organized,
which most non-technical staff can't do. Today they have to ask a colleague who works closely with the database to
write those queries for them, which takes time and slows down every new question. When people try it on their own,
a query that's slightly wrong can quietly leave out important information, so they miss things that are already in
the data.  

## Our Approach

**Ask Questions in Plain English**

Users type a question the way they would ask a colleague, and an AI assistant (Claude on Amazon Bedrock) finds the
answer in the organization's databases. It replies with a chart, a short written explanation and the data behind it.
If a question is too vague, the assistant asks what the user means, and after each answer it suggests follow-up
questions to explore next. It always works from what is in the databases right now, so answers stay current as the
data changes.

**Keeping the Data Safe**

The assistant can only read data. It can never change or delete anything. Sensitive information such as contact
details, addresses or ID numbers can be hidden from it completely, so it cannot show what it cannot see. Every request
is checked before it runs, and Amazon Bedrock Guardrails turn away off-topic requests and mask any personal
information that might appear in an answer.

**Built on Serverless AWS**

Everything runs on managed AWS services that grow with use and cost very little when nobody is using them. The
database (Amazon Aurora Serverless) pauses itself when idle, so the first question after a quiet period may take a few
extra seconds. The whole system is set up automatically with one command, and each developer or environment (for
example development and production) can have its own separate copy.

**Dashboard and Chat**

A web app brings it all together. Users chat with the assistant, reopen past conversations and export results as CSV
or PDF. Any chart can be pinned to a personal dashboard that refreshes with live data, and each database can have an
overview page that shows its key numbers and charts at a glance.

---

# Architecture

<img src="docs/architecture-diagram.png" alt="SQL Data Assistant Architecture Diagram" width="800">

---

# Tech Stack

| Category                      | Technology                                                                     | Purpose                                                        |
|:------------------------------|:-------------------------------------------------------------------------------|:---------------------------------------------------------------|
| **Amazon Web Services (AWS)** | [Amazon Bedrock](https://aws.amazon.com/bedrock/)                              | Runs the AI assistant (Claude) that answers questions          |
|                               | [Amazon Bedrock Guardrails](https://aws.amazon.com/bedrock/guardrails/)        | Keeps the assistant on topic and masks personal information    |
|                               | [Amazon Aurora Serverless (PostgreSQL)](https://aws.amazon.com/rds/aurora/serverless/) | Stores the databases the assistant queries             |
|                               | [AWS Lambda](https://aws.amazon.com/lambda/)                                   | Runs the backend logic without servers to manage              |
|                               | [Amazon API Gateway](https://aws.amazon.com/api-gateway/)                      | Connects the website to the backend, including live chat       |
|                               | [Amazon DynamoDB](https://aws.amazon.com/dynamodb/)                            | Saves conversations and pinned charts                          |
|                               | [Amazon Cognito](https://aws.amazon.com/cognito/)                              | Handles user accounts and sign-in                              |
|                               | [AWS Amplify Hosting](https://aws.amazon.com/amplify/hosting/)                 | Hosts the website                                              |
|                               | [AWS Secrets Manager](https://aws.amazon.com/secrets-manager/)                 | Keeps database passwords secure                                |
|                               | [Amazon S3](https://aws.amazon.com/s3/)                                        | Holds the database files while they are loaded                 |
|                               | [AWS CDK](https://aws.amazon.com/cdk/)                                         | Sets up all of the above automatically                         |
| **Backend**                   | [Python](https://www.python.org/)                                              | Language for the backend and database loader                   |
| **Frontend**                  | [React](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/)    | Builds the web app                                             |
|                               | [Vite](https://vite.dev/)                                                      | Builds and serves the web app during development               |
|                               | [Tailwind CSS](https://tailwindcss.com/)                                       | Styling                                                        |
|                               | [Recharts](https://recharts.org/)                                              | Draws the charts                                               |
| **Data**                      | [PostgreSQL](https://www.postgresql.org/)                                      | Database exports (`.sql` files) placed in the `database/` folder |

---

# Deployment

## Prerequisites

1. An [AWS account](https://signin.aws.amazon.com/signup?request_type=register) that can use Anthropic Claude models
   in [Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html). The solution deploys to
   `us-east-1` by default.
2. **Node.js 24**: [Download here](https://nodejs.org/) or use [nvm](https://github.com/nvm-sh/nvm)
3. **AWS CLI**: [Installation Guide](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)
4. **AWS CDK**: install with:
   ```bash
   npm install -g aws-cdk
   ```
5. **Docker**: [Download here](https://www.docker.com/get-started/). Docker must be running during deployment.
6. **Git**: [Download here](https://git-scm.com/)
7. **A bash shell**: built in on macOS and Linux. On Windows, use [Git Bash](https://git-scm.com/downloads) or
   [WSL](https://learn.microsoft.com/en-us/windows/wsl/install). The frontend deploy script also needs `zip` and
   `curl`.

> **Note:** The database is placed in the AWS account's **default VPC**, so the account and region must have one.
> Most accounts do. If yours was deleted, see
> [Create a default VPC](https://docs.aws.amazon.com/vpc/latest/userguide/work-with-default-vpc.html).

## AWS Configuration

1. **Sign in to AWS from the command line.** Use access keys:
   ```bash
   aws configure
   ```
   Or, if your organization uses single sign-on:
   ```bash
   aws configure sso
   aws sso login --profile <profile-name>
   export AWS_PROFILE=<profile-name>
   ```

2. **Check that it worked.** This should print your AWS account ID:
   ```bash
   aws sts get-caller-identity
   ```

The deploy script prepares the account for CDK (`cdk bootstrap`) on its first run, so you don't need to do that
separately.

## Quick Start (Recommended)

Every deployment has a **stage** (for example `dev` or `prod`). Development stages also take your name, so each
developer gets a separate copy (`sql-data-assistant-<your-name>-dev`). Production needs no name
(`sql-data-assistant-prod`). The same options are used in every step below.

1. **Clone the repository:**
   ```bash
   git clone https://github.com/[org]/[repo].git
   cd [repo]
   ```

2. **Deploy the backend.** This creates all the AWS resources and loads the databases in the `database/` folder (see
   [Loading Databases](#loading-databases)). Out of the box that is a made-up sample store, so you can try everything
   before adding your own data. The first deployment can take 20 minutes or more.
   ```bash
   cd infra
   npm run deploy -- --stage dev --dev-name <your-name>
   ```
   For production, use `npm run deploy -- --stage prod`. On later deployments you can add `--skip-bootstrap` to save
   a step.

3. **Connect the website to the backend.** This reads the new backend's addresses and saves them to
   `frontend/.env`:
   ```bash
   cd ../frontend
   npm run setup-dev -- --stage dev --dev-name <your-name>
   ```

4. **Publish the website:**
   ```bash
   npm run deploy -- --stage dev --dev-name <your-name>
   ```
   When it finishes, the script prints the website address, e.g. `https://main.xxxxxxxx.amplifyapp.com`.

After step 2, the deployment also lists these values (outputs), which you can find later in the AWS CloudFormation
console under the stack's **Outputs** tab:

| Output             | What it is                                     |
|:-------------------|:-----------------------------------------------|
| `ApiUrl`           | Address of the backend API                     |
| `WebSocketUrl`     | Address used for live chat                     |
| `UserPoolId`       | Amazon Cognito user pool (user accounts)       |
| `UserPoolClientId` | Amazon Cognito app client used by the website  |
| `CognitoRegion`    | AWS region of the deployment                   |
| `AmplifyAppId`     | AWS Amplify app that hosts the website         |
| `DbClusterArn`     | Amazon Aurora database cluster                 |

<details>
<summary><strong>Manual Deployment Steps</strong></summary>

### Backend Deployment

```bash
cd infra
npm install
npm run build
npx cdk bootstrap -c stage=dev -c devName=<your-name>   # first time only, per account and region
npx cdk deploy -c stage=dev -c devName=<your-name>
```

Every `cdk` command needs `-c stage=...`, and outside production also `-c devName=...`.

### Frontend Deployment

```bash
cd frontend
npm run setup-dev -- --stage dev --dev-name <your-name>   # writes .env from the stack outputs
npm run build
```

Then upload the contents of `frontend/dist/` to the Amplify app named in the `AmplifyAppId` output:

```bash
AMPLIFY_APP_ID=$(aws cloudformation describe-stacks \
    --stack-name sql-data-assistant-<your-name>-dev \
    --query "Stacks[0].Outputs[?OutputKey=='AmplifyAppId'].OutputValue" \
    --output text)
cd dist && zip -r /tmp/deploy.zip . && cd ..

# Prints a zipUploadUrl and a jobId to use in the next two commands
aws amplify create-deployment --app-id $AMPLIFY_APP_ID --branch-name main
curl --request PUT --upload-file /tmp/deploy.zip "<zipUploadUrl>"
aws amplify start-deployment --app-id $AMPLIFY_APP_ID --branch-name main --job-id <jobId>
```

</details>

## Loading Databases

The assistant answers questions over the PostgreSQL databases you put in the `database/` folder. They are loaded
automatically when the backend is deployed:

- Each `.sql` file is loaded into its own database in Amazon Aurora.
- Databases that already exist are **left alone**, so redeploying never overwrites or duplicates data.
- If a load fails partway, the half-loaded database is removed and the next deployment tries again.
- The loader runs only when the files in `database/`, the settings file or the loader itself change. Its progress and errors appear in
  Amazon CloudWatch Logs under the `DbLoader` function.

### The Sample Database

The project comes with one sample database, `database/sample_store.sql`: a made-up chain of 25 stores with its
products, loyalty customers and about 27,000 orders from 2023 to 2025. Every name, email and address in it is
invented. The default settings file, `config/assistant.yaml`, is set up for it, including the dashboard and the
privacy settings: the assistant can count and group customers but never sees their names, contact details or the
notes written about them.

### Using Your Own Settings File

You can keep your own settings in a separate file and leave the sample one as it is. Copy `config/assistant.yaml`
to, say, `config/my-data.yaml`, change it as described below, and pick it when you deploy:
```bash
npm run deploy -- --stage dev --dev-name <your-name> --config config/my-data.yaml
```
(Setting `ASSISTANT_CONFIG=config/my-data.yaml` does the same.) Use the same file on every deployment of that
stack: a deployment without it switches the app back to the sample database.

Dump files can sit in subfolders of `database/` (for example `dump: my-team/my_data.sql`). Only the files your
settings file names are uploaded.

### Adding a Database

1. **Export the database** as a plain SQL file and place it in the `database/` folder:
   ```bash
   pg_dump --format=plain --no-owner --no-privileges -d <source_db> -f database/my_data.sql
   ```

2. **Describe it in the settings file**, `config/assistant.yaml` or your own copy of it. Everything about a database lives in one entry
   under `datasets`: its short name and description, the file to load, the starter questions shown in the chat, and
   the headline numbers and charts on the dashboard. The easiest way is to copy an existing entry and change it.
   The name at the start of the entry becomes the database name: lowercase letters, numbers and underscores only.
   ```yaml
   datasets:
     my_data:
       label: My Data
       description: "My Data: a short description of what this database contains"
       dump: my_data.sql
       starter_questions:
         - How many records are in each category?
       overview:
         kpis:
           - label: Total records
             sql: SELECT COUNT(*) FROM my_table
         charts:
           - title: Records by category
             type: bar
             sql: SELECT category, COUNT(*) AS records FROM my_table GROUP BY 1 ORDER BY 2 DESC
   ```
   **If it contains personal or sensitive information**, add `curated_schemas` (the schemas the assistant should see)
   and `search_path: assistant` to the entry. The assistant will then see only a filtered copy of those tables. List
   any tables or columns to hide under `privacy` in the same file.

3. **Check the rest of the settings file.** The `agent` instructions and the `guardrail` description should still
   describe your data, or questions about it may be turned away as off topic. The comments in the file explain
   each setting.

4. **Redeploy** the backend, then the website (Quick Start steps 2 and 4).

> **Tip:** The assistant reads the table and column descriptions stored in the database. Adding them to your export
> (`COMMENT ON TABLE ...` / `COMMENT ON COLUMN ...`) helps it understand the data and give better answers.

To **remove** a database, delete its entry from the settings file and redeploy.

### Updating an Existing Database

Because existing databases are never overwritten, replacing data takes a few steps:

1. Replace the `.sql` file in `database/` with the new export.
2. Delete the old database. In the AWS Console, open **Amazon RDS → Query editor**, connect to the cluster with the
   database's admin secret (in AWS Secrets Manager), and run:
   ```sql
   DROP DATABASE my_data;
   ```
3. Redeploy the backend. The new file is loaded.

## Local Development

To run the website on your computer against a deployed backend:

```bash
cd frontend
npm run setup-dev -- --stage dev --dev-name <your-name>
npm run dev
```

Then open http://localhost:5173. The backend always runs in AWS.

## Removing a Deployment

```bash
cd infra
npx cdk destroy -c stage=dev -c devName=<your-name>
```

Development deployments delete everything. Production (`-c stage=prod`) keeps user accounts and saved conversations
and takes a final snapshot of the database.

---

# Usage

1. **Open the app.** When the frontend deploy finishes, it prints the website address, for example
   `https://main.xxxxxxxx.amplifyapp.com`. You can also find it in the AWS Amplify console under the app named in
   the `AmplifyAppId` output.

2. **Create an account and sign in.** The sign-in page has no sign-up form, so an administrator creates each account
   in the user pool from the `UserPoolId` output, with the person's email and a temporary password. The first
   time someone signs in, the app asks for their first and last name and a new password (at least 8 characters,
   with an uppercase letter, a lowercase letter and a number).

   <details>
   <summary><strong>Creating an account</strong></summary>

   With the AWS CLI:

   ```bash
   aws cognito-idp admin-create-user \
       --user-pool-id <UserPoolId> \
       --username person@example.com \
       --user-attributes Name=email,Value=person@example.com Name=email_verified,Value=true \
       --temporary-password 'TempPass123' \
       --message-action SUPPRESS
   ```

   `--message-action SUPPRESS` skips the welcome email, so share the temporary password yourself. Leave it out to have
   Cognito email it instead.

   In the AWS console: open **Amazon Cognito**, pick the user pool, go to **Users**, choose **Create user**, enter
   the email address and set a temporary password.

   </details>

3. **Load your data.** The app comes with a sample database, so you can try it right away. To use your own data, see
   [Loading Databases](#loading-databases).

4. **Ask a question.** On the **Chat** tab, type a question in plain English, for example "Which stores had the most
   sales last year?", and press **Send**. If you don't know where to start, pick one of the example questions on the
   welcome screen or **Not sure where to start? Help me explore the data**. The assistant shows what it is doing
   while it works, then answers with:
   - a chart, which you can switch between bar, line, pie and scatter where those make sense, or flip to a table
     with **Table**
   - a short written explanation
   - suggested follow-up questions under **Try next**, which you can click to ask
   - **How I got this**, which opens the database queries it ran and the rows they returned

   If a question is unclear, the assistant asks what you meant and offers choices. Past chats are listed on the left,
   where you can reopen or delete them, and **New chat** starts a fresh one. Each person sees only their own chats.

5. **Pin charts to your dashboard.** Press **📌 Pin** on any chart to add it to the **Dashboard** tab. Pinned charts
   run their query again each time the dashboard opens, so they always show current data. Press **↻** to refresh a
   chart, **ⓘ Info** to see the question and query behind it, and **✕** to remove it (you have a few seconds to
   undo). The dashboard also has an overview of each database with its key numbers and charts. Each person has their
   own pins.

6. **Export results.**
   - **A whole chat:** **⬇ Export chat PDF** at the top of the chat saves every question in it, with the queries,
     charts, data and answers, as one PDF.
   - **One chart:** pin it, then open **ⓘ Info** on it in the dashboard. **⬇ CSV** saves its data and
     **⬇ Export PDF** saves the chart, its data, the question and the query.
   - **Query results:** under **How I got this**, **Download CSV** saves the full result of that query (up to 5,000
     rows).

---

# Costs

The solution only costs real money when people use it. When nobody is asking questions, the database pauses itself
and almost everything else is free, so the running cost of an idle deployment is about a dollar a month. Most of the
cost comes from the AI assistant, which is billed per question.

All estimates are for the US East (N. Virginia) region, based on AWS pricing as of November 2026, and leave out the
AWS Free Tier. Actual costs depend on how much the app is used and how large your databases are, so treat these as a
guide.

## Estimated Monthly Recurring Costs

These are the costs of a deployment that is set up but rarely used.

| Service                         | Estimated Cost | Notes                                                                                   |
|:--------------------------------|---------------:|:----------------------------------------------------------------------------------------|
| Amazon Aurora Serverless        |      ~$0–0.10* | Pauses when idle, so you pay only for storage ($0.10 per GB-month) while it is paused  |
| AWS Secrets Manager             |          $0.80 | Two database passwords at $0.40 each                                                    |
| AWS Lambda                      |            ~$0 | Charged per request, and only runs when someone uses the app                            |
| Amazon API Gateway              |            ~$0 | Charged per request ($3.50 per million) and per chat message ($1.00 per million)        |
| Amazon DynamoDB                 |            ~$0 | Charged per request; conversations and pins take up very little space                   |
| Amazon Cognito                  |            ~$0 | Free for the first 10,000 active users each month                                       |
| AWS Amplify Hosting             |            <$1 | Website storage and bandwidth ($0.15 per GB served)                                     |
| Amazon CloudWatch Logs          |            <$1 | Application logs                                                                        |
| **Total Baseline**              | **~$1–3/month** | Not counting questions asked (see below)                                               |

\* Plus database time while the app is in use. See [Database Time](#database-time).

## Per-Question Costs

Each question goes to Claude on Amazon Bedrock. With every question, the assistant reads a description of your
databases (their tables, columns and example values) so it knows where to look, then takes a few steps: writing a
query, reading the results, making a chart and writing the answer. Repeated parts are cached, which makes them about
90% cheaper to re-read.

The example below is for a typical question, with a database description of about 20,000 tokens (a token is roughly
four characters of text) and about four steps per question.

| Model / Service                                                  | Usage per question | Cost        |
|:-----------------------------------------------------------------|:------------------:|------------:|
| Claude Sonnet: database description, first read (cache write)    |   ~20,000 tokens   |      ~$0.08 |
| Claude Sonnet: database description, re-read from cache          |   ~60,000 tokens   |      ~$0.02 |
| Claude Sonnet: the question, data results and conversation       |   ~20,000 tokens   |      ~$0.07 |
| Claude Sonnet: the assistant's output (queries, charts, answer)  |   ~4,000 tokens    |      ~$0.07 |
| Amazon Bedrock Guardrails: checking the question and answer      |   ~5 text units    |     <$0.01 |
| **Total per question**                                           |                    | **~$0.25** |

Based on Claude Sonnet prices through Amazon Bedrock's US cross-region inference: $3.30 per million input tokens,
$16.50 per million output tokens, $4.125 per million for cache writes and $0.33 per million for cache reads.

Expect roughly **$0.10–0.40 per question**. Costs go up for:

- **Larger databases**, since the description the assistant reads is longer.
- **Long conversations**, since earlier messages are sent again with each follow-up.
- **Complex questions** that need several queries.

Costs go down when questions are asked within a few minutes of each other, because the database description is
already cached (that saves about $0.06 per question).

## Database Time

The database starts automatically when someone asks a question or opens the dashboard. It pauses again after about 5
minutes of inactivity. While it is running it costs about $0.06–0.12 per hour ($0.12 per capacity unit-hour, at 0.5–1
unit for typical use). A team that uses the app a couple of hours each working day would pay about **$3–5 per month**.

## Example Monthly Costs

| Usage                           | AI assistant (Bedrock) | Database time | Everything else | **Estimated total** |
|:--------------------------------|-----------------------:|--------------:|----------------:|--------------------:|
| 100 questions / month           |                   ~$25 |           ~$1 |           ~$1–3 |        **~$27–30** |
| 500 questions / month           |                  ~$125 |           ~$3 |           ~$1–3 |      **~$130–135** |
| 1,000 questions / month         |                  ~$250 |           ~$6 |           ~$2–4 |      **~$260–265** |

## One-Time Costs

Loading the databases during the first deployment uses a few minutes of AWS Lambda and database time. For databases a
few megabytes in size this costs **under $0.10**. Very large databases take longer to load and cost proportionally
more, but it is still a one-time charge per deployment.

> **Note:** All cost estimates are based on AWS pricing as of November 2026 and may change. Actual costs vary with
> usage, database size and region. Use the [AWS Pricing Calculator](https://calculator.aws/) for an estimate tailored
> to your workload, and consider setting up [AWS Budgets](https://aws.amazon.com/aws-cost-management/aws-budgets/)
> alerts to monitor spending.

---

# Credits

**SQL Data Assistant** is an open-source project developed by the Pitt Cloud Innovation Center.

**Development Team:**

- [Sean Milliken](https://www.linkedin.com/in/sean-milliken/)

**Project Leadership:**

- **Technical Lead**: [Maciej Zukowski](https://www.linkedin.com/in/[profile]/) — Solutions Architect, AWS
- **Program Manager**: [Full Name](https://www.linkedin.com/in/[profile]/) — Senior Applications Architect, University of Pittsburgh

**Special Thanks**:

- [Zekai Hu](https://www.linkedin.com/in/zekai-hu-86bb7a249/) — Data Engineer, CALSTART, Project Stakeholder  
  
  
> This project is designed and developed with guidance and support from
> the [University of Pittsburgh Cloud Innovation Center, powered by AWS](https://digital.pitt.edu/cic).

---

# License

This project is licensed under the [MIT License](./LICENSE).

```plaintext
MIT License

Copyright (c) 2026 University of Pittsburgh Health Sciences and Sports Analytics Cloud Innovation Center

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

For questions, issues, or contributions, please visit our [GitHub repository](https://github.com/[org]/[repo]) or
contact the development team.

---

# Disclaimers

**Customers are responsible for making their own independent assessment of the information in this document.**

**This document:**  
(a) is for informational purposes only,  
(b) references AWS product offerings and practices, which are subject to change without notice,  
(c) does not create any commitments or assurances from AWS and its affiliates, suppliers or licensors. AWS products or
services are provided "as is" without warranties, representations, or conditions of any kind, whether express or
implied. The responsibilities and liabilities of AWS to its customers are controlled by AWS agreements, and this
document is not part of, nor does it modify, any agreement between AWS and its customers, and  
(d) is not to be considered a recommendation or viewpoint of AWS.

**Additionally, you are solely responsible for testing, security and optimizing all code and assets on GitHub repo, and
all such code and assets should be considered:**  
(a) as-is and without warranties or representations of any kind,  
(b) not suitable for production environments, or on production or other critical data, and  
(c) to include shortcuts in order to support rapid prototyping such as, but not limited to, relaxed authentication and
authorization and a lack of strict adherence to security best practices.

**All work produced is open source. More information can be found in the GitHub repo.**