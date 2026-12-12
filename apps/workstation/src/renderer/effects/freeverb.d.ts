declare module 'freeverb' {
  interface Freeverb extends GainNode {
    roomSize: number;
    dampening: number;
    readonly wet: AudioParam;
    readonly dry: AudioParam;
    readonly combFilters: readonly DelayNode[];
  }
  export default function freeverb(context: BaseAudioContext): Freeverb;
}
