import type { ExpoConfig, ConfigContext } from 'expo/config';

// 動体検知カメラ PoC（技術検証用）。外部送信なし・解析/広告SDKなし・マイク権限なし。
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: '動体検知カメラ',
  slug: 'motion-camera',
  owner: 'allsunday1122',
  version: '0.1.0',
  orientation: 'portrait',
  scheme: 'motioncamera',
  icon: './assets/icon.png',
  userInterfaceStyle: 'dark',
  ios: {
    supportsTablet: false,
    bundleIdentifier: 'jp.allsunday1122.motioncamera',
    buildNumber: '1',
    icon: './assets/icon.png',
    infoPlist: {
      NSCameraUsageDescription:
        '動きを検知して動画クリップを端末内に保存するためにカメラを使用します。映像は端末の外へ送信されません。',
      ITSAppUsesNonExemptEncryption: false
    }
  },
  plugins: [
    [
      'expo-build-properties',
      {
        ios: {
          enableSceneSupport: true
        }
      }
    ]
  ]
});
