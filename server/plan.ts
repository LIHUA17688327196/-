import { DEFAULT_OUTPUT_CONFIG } from '../shared/pipeline.js';
import type { AudioConfig, OutputConfig, OutputPlanItem } from '../shared/types.js';

export function effectiveOutputConfig(output: OutputConfig | null): OutputConfig {
  return output ?? DEFAULT_OUTPUT_CONFIG;
}

/**
 * The batch plan is derived only from the two optional node configs.
 * Output nodes never act per segment, and "audio only" makes the output node a
 * visible no-op instead of letting it leak video artifacts into delivery.
 */
export function planOutputs(output: OutputConfig | null, audio: AudioConfig | null): OutputPlanItem[] {
  if (audio?.mode === 'only') {
    return [{ kind: 'audio', format: audio.format }];
  }
  const videoFormat = effectiveOutputConfig(output).container;
  const plan: OutputPlanItem[] = [{ kind: 'video', format: videoFormat }];
  if (audio) plan.push({ kind: 'audio', format: audio.format });
  return plan;
}
