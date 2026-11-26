import type { ConfigContext } from 'expo/config';

export default function withFirebase({ config }: ConfigContext) {
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  if (!googleServicesFile) {
    if (process.env.EAS_BUILD === 'true') {
      throw new Error('Set GOOGLE_SERVICES_JSON as an EAS production File variable before building AlphaPitch.');
    }
    return config;
  }

  return {
    ...config,
    android: { ...config.android, googleServicesFile },
  };
}
