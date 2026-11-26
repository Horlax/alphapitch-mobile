/// <reference types="node" />

import { readFileSync } from 'node:fs';

import type { ConfigContext } from 'expo/config';

const firebaseProjectId = 'alphapitch-7c428';
const androidPackage = 'com.horlax.alphapitch';

export default function withFirebase({ config }: ConfigContext) {
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  if (!googleServicesFile) {
    if (process.env.EAS_BUILD === 'true') {
      throw new Error('Set GOOGLE_SERVICES_JSON as an EAS production File variable before building AlphaPitch.');
    }
    return config;
  }

  let firebase: {
    project_info?: { project_id?: string };
    client?: Array<{ client_info?: { android_client_info?: { package_name?: string } } }>;
  };
  try {
    firebase = JSON.parse(readFileSync(googleServicesFile, 'utf8'));
  } catch {
    throw new Error('GOOGLE_SERVICES_JSON must point to a valid Firebase Android configuration file.');
  }
  if (firebase?.project_info?.project_id !== firebaseProjectId ||
      !Array.isArray(firebase.client) ||
      !firebase.client.some((client) => client?.client_info?.android_client_info?.package_name === androidPackage)) {
    throw new Error(`Use the Firebase config for ${androidPackage} in ${firebaseProjectId}.`);
  }

  return {
    ...config,
    android: { ...config.android, googleServicesFile },
  };
}
