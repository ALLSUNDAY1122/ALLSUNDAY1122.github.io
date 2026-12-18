import type { ExpoConfig, ConfigContext } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: '撮る単語帳',
  slug: 'toru-tango',
  version: '1.0.3',
  orientation: 'portrait',
  scheme: 'torutango',
  userInterfaceStyle: 'light',
  icon: './assets/icon.png',
  ios: {
    supportsTablet: false,
    bundleIdentifier: 'com.allsunday1122.torutango',
    buildNumber: '25',
    infoPlist: {
      NSCameraUsageDescription: '教材を撮影して単語カード作成に利用します。',
      NSPhotoLibraryUsageDescription: '教材写真を選択して単語カード作成に利用します。',
      ITSAppUsesNonExemptEncryption: false
    }
  },
  android: {
    package: 'com.allsunday1122.torutango',
    adaptiveIcon: {
      foregroundImage: './assets/icon.png',
      backgroundColor: '#4f46e5'
    }
  },
  plugins: [
    'expo-router',
    [
      'expo-splash-screen',
      {
        image: './assets/icon.png',
        imageWidth: 200,
        resizeMode: 'contain',
        backgroundColor: '#4f46e5'
      }
    ],
    [
      'expo-image-picker',
      {
        photosPermission: '教材写真を選択して単語カード作成に利用します。',
        cameraPermission: '教材を撮影して単語カード作成に利用します。',
        microphonePermission: false
      }
    ],
    [
      'expo-build-properties',
      {
        ios: {
          enableSceneSupport: true
        }
      }
    ]
  ],
  experiments: {
    typedRoutes: true
  },
  extra: {
    privacyPolicyUrl: 'https://allsunday1122.github.io/toru-tango/privacy-policy.html',
    supportUrl: 'https://allsunday1122.github.io/legal/support.html'
  }
});
