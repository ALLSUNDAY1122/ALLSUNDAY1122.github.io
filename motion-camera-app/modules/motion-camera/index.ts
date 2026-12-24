import {
  NativeModule,
  requireNativeViewManager,
  requireOptionalNativeModule
} from 'expo-modules-core';
import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';

export type Sensitivity = 'low' | 'medium' | 'high';

export type Clip = {
  id: string;
  path: string;
  thumbnailPath?: string;
  createdAt: number;
  durationSec: number;
  sizeBytes: number;
  protected: boolean;
  droppedFrames?: number;
  motionCount?: number;
};

/** 検知エリア。プレビュー表示（縦向き）の正規化座標（0〜1）。 */
export type DetectionArea = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type CameraSettings = {
  sensitivity: Sensitivity;
  capacityLimitBytes: number;
  /** フレーム差分の比較間隔（秒）。0 は毎フレーム比較。 */
  comparisonIntervalSec: number;
  /** しきい値超過が何回連続したら検知とするか（1〜5）。 */
  requiredConsecutiveCount: number;
  hasArea: boolean;
  areaX?: number;
  areaY?: number;
  areaWidth?: number;
  areaHeight?: number;
};

export type SetupInfo = {
  meanLuminance: number;
  freeBytes: number;
  usedBytes: number;
  limitBytes: number;
  testDetectionCount: number;
  lastTestDetectionAt?: number;
};

export type StorageInfo = {
  usedBytes: number;
  limitBytes: number;
  freeBytes: number;
  clipCount: number;
  protectedCount: number;
  lastDeletionReason?: string;
  lastDeletionAt?: number;
};

export type ErrorEntry = {
  timestamp: number;
  reason: string;
};

export type SessionReport = {
  monitoring: boolean;
  recording: boolean;
  detectionCount: number;
  savedCount: number;
  failedCount: number;
  interruptions: string[];
  /** 録画開始回数（8時間検証用） */
  recordingStartCount: number;
  /** 最終フレーム受信時刻（epoch ms）。未受信なら undefined。 */
  lastFrameAt?: number;
  /** エラー履歴（直近10件） */
  errorHistory: ErrorEntry[];
  /** 直近の検知スコア（変化セル割合 0〜1） */
  detectionScore: number;
  comparisonIntervalSec: number;
  requiredConsecutiveCount: number;
  elapsedSec: number;
  startedAt?: number;
  endedAt?: number;
  previousAbnormalTermination: boolean;
  previousStartedAt?: number;
};

export type StateEvent = {
  monitoring: boolean;
  recording: boolean;
  detectionCount: number;
  detectionScore?: number;
};

export type MotionEvent = {
  timestamp: number;
  detectionCount: number;
};

export type FailureEvent = {
  reason: string;
  timestamp: number;
};

type MotionCameraEvents = {
  onStateChanged: (event: StateEvent) => void;
  onMotionDetected: (event: MotionEvent) => void;
  onClipSaved: (event: Clip) => void;
  onClipFailed: (event: FailureEvent) => void;
  onInterruption: (event: FailureEvent) => void;
};

declare class MotionCameraNativeModule extends NativeModule<MotionCameraEvents> {
  getCameraPermissionStatus(): string;
  requestCameraPermission(): Promise<boolean>;
  startPreview(): void;
  startMonitoring(sensitivity: Sensitivity, dimScreen: boolean): void;
  setSensitivity(sensitivity: Sensitivity): void;
  setDetectionTuning(comparisonIntervalSec: number, requiredConsecutiveCount: number): void;
  stopMonitoring(): Promise<SessionReport>;
  getReport(): SessionReport;
  getSettings(): CameraSettings;
  getSetupInfo(): SetupInfo;
  setDetectionArea(x: number, y: number, width: number, height: number): void;
  clearDetectionArea(): void;
  listClips(): Clip[];
  deleteClip(id: string): boolean;
  setClipProtected(id: string, protected: boolean): boolean;
  getStorageInfo(): StorageInfo;
  setCapacityLimit(bytes: number): StorageInfo;
}

const nativeModule =
  requireOptionalNativeModule<MotionCameraNativeModule>('MotionCamera');

export const isMotionCameraAvailable = nativeModule !== null;

function requireModule(): MotionCameraNativeModule {
  if (!nativeModule) {
    throw new Error(
      '動体検知モジュールはExpo Goでは利用できません。EAS開発ビルドまたは本番ビルドで実行してください。'
    );
  }
  return nativeModule;
}

export const MotionCameraPreview: ComponentType<ViewProps> | null =
  isMotionCameraAvailable
    ? requireNativeViewManager<ViewProps>('MotionCamera')
    : null;

export function getCameraPermissionStatus(): string {
  return requireModule().getCameraPermissionStatus();
}

export function requestCameraPermission(): Promise<boolean> {
  return requireModule().requestCameraPermission();
}

export function startPreview(): void {
  requireModule().startPreview();
}

export function startMonitoring(sensitivity: Sensitivity, dimScreen: boolean): void {
  requireModule().startMonitoring(sensitivity, dimScreen);
}

export function setSensitivity(sensitivity: Sensitivity): void {
  requireModule().setSensitivity(sensitivity);
}

export function setDetectionTuning(
  comparisonIntervalSec: number,
  requiredConsecutiveCount: number
): void {
  requireModule().setDetectionTuning(comparisonIntervalSec, requiredConsecutiveCount);
}

export function stopMonitoring(): Promise<SessionReport> {
  return requireModule().stopMonitoring();
}

export function getReport(): SessionReport {
  return requireModule().getReport();
}

export function getSettings(): CameraSettings {
  return requireModule().getSettings();
}

export function getSetupInfo(): SetupInfo {
  return requireModule().getSetupInfo();
}

export function setDetectionArea(area: DetectionArea): void {
  requireModule().setDetectionArea(area.x, area.y, area.width, area.height);
}

export function clearDetectionArea(): void {
  requireModule().clearDetectionArea();
}

export function listClips(): Clip[] {
  return requireModule().listClips();
}

export function deleteClip(id: string): boolean {
  return requireModule().deleteClip(id);
}

export function setClipProtected(id: string, protectedValue: boolean): boolean {
  return requireModule().setClipProtected(id, protectedValue);
}

export function getStorageInfo(): StorageInfo {
  return requireModule().getStorageInfo();
}

export function setCapacityLimit(bytes: number): StorageInfo {
  return requireModule().setCapacityLimit(bytes);
}

export function addStateListener(listener: (event: StateEvent) => void) {
  return requireModule().addListener('onStateChanged', listener);
}

export function addMotionListener(listener: (event: MotionEvent) => void) {
  return requireModule().addListener('onMotionDetected', listener);
}

export function addClipSavedListener(listener: (event: Clip) => void) {
  return requireModule().addListener('onClipSaved', listener);
}

export function addClipFailedListener(listener: (event: FailureEvent) => void) {
  return requireModule().addListener('onClipFailed', listener);
}

export function addInterruptionListener(listener: (event: FailureEvent) => void) {
  return requireModule().addListener('onInterruption', listener);
}
