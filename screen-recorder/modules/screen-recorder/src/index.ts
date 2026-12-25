import { requireNativeModule, requireNativeViewManager } from 'expo-modules-core';

export const ScreenRecorderNative = requireNativeModule('ScreenRecorder');
export const BroadcastPickerView = requireNativeViewManager('ScreenRecorder');
