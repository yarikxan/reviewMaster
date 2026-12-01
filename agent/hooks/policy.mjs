// Pure policy: never infer authorization from a prompt or tool result.
export function classifyTool(event) {
  const name = event.tool_name;
  if (name === 'apply_patch') return 'edit';
  // Shell commands, custom tools and indirect writes are not reliably classifiable.
  return 'other';
}

export function decide({ event, required, mode, identityScope, baseline, publication, resume, attempts = 0 }) {
  if (mode === 'off' || !required) return { action: 'allow' };
  const strict = mode === 'enforce' && identityScope === 'turn';
  if (event.hook_event_name === 'PreToolUse' && classifyTool(event) === 'edit') {
    if (resume === false) return { action: strict ? 'deny' : 'warn', reason: 'Managed/manual repair context is not authorized.' };
    if (!baseline) return { action: strict ? 'deny' : 'warn', reason: 'Capture or recover the exact task baseline before editing.' };
  }
  if (event.hook_event_name === 'Stop' && !publication) {
    return { action: strict && attempts < 2 && !event.stop_hook_active ? 'retry' : 'warn', reason: 'ReviewMaster handoff is not confirmed. Check the baseline, Git state and saved report; retain the exact private artifact and disclose any blocker. Do not retry an uncertain or cancelled run blindly.' };
  }
  return { action: 'allow' };
}
