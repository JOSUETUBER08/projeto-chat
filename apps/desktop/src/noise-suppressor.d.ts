declare module "@sapphi-red/web-noise-suppressor" {
  export function loadRnnoise(options: { url: string; simdUrl?: string }): Promise<unknown>;
  export const RnnoiseWorkletNode: new (context: BaseAudioContext, options: Record<string, unknown>) => AudioWorkletNode;
  export const NoiseGateWorkletNode: new (context: BaseAudioContext, options: Record<string, unknown>) => AudioWorkletNode;
}
