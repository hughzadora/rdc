export type Compensation = { label: string; run: () => Promise<boolean> };

export async function compensate(
  steps: Compensation[],
): Promise<{ restored: string[]; errors: unknown[] }> {
  const restored: string[] = [];
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      if (await step.run()) restored.push(step.label);
    } catch (error) {
      errors.push(error);
    }
  }
  return { restored, errors };
}
