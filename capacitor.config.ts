import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'work.webart.coder',
  appName: 'Coder',
  webDir: 'dist/app/browser',
  plugins: {
    FirebaseAuthentication: {
      // Native SDKs only fetch the token; the Firebase JS SDK (used by Firestore) signs in with it.
      skipNativeAuth: true,
      providers: ['google.com', 'apple.com']
    }
  },
  experimental: {
    ios: {
      spm: {
        swiftToolsVersion: '6.1',
        // GoogleSignIn only; leaves out the Facebook SDK.
        packageTraits: {
          '@capacitor-firebase/authentication': ['Google']
        }
      }
    }
  }
};

export default config;
