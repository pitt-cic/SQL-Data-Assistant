import { CognitoUserPool, type CognitoUserSession } from 'amazon-cognito-identity-js';

const poolData = {
  UserPoolId: import.meta.env.VITE_USER_POOL_ID || '',
  ClientId: import.meta.env.VITE_USER_POOL_CLIENT_ID || '',
};

export const userPool = new CognitoUserPool(poolData);

export const cognitoConfig = {
  region: import.meta.env.VITE_AWS_REGION || 'us-east-1',
  userPoolId: poolData.UserPoolId,
  clientId: poolData.ClientId,
};

/** Current user's Cognito ID token (refreshed if expired). Rejects when nobody is signed in. */
export function getIdToken(): Promise<string> {
  return new Promise((resolve, reject) => {
    const user = userPool.getCurrentUser();
    if (!user) return reject(new Error('Not signed in'));
    user.getSession((err: Error | null, session: CognitoUserSession | null) => {
      if (err || !session?.isValid()) return reject(err ?? new Error('Session expired'));
      resolve(session.getIdToken().getJwtToken());
    });
  });
}
