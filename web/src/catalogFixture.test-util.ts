// A small catalog for node tests of run settings.
import type { Catalog } from './api.ts'

export const CAT = {
  models: [
    { key: 'deepseek-v4.1-flash', label: 'DeepSeek', variants: ['low', 'high'], default_variant: 'low', weight: 'light', fast: false, tokens_per_second: null, free: true },
    { key: 'claude-sonnet-5.5', label: 'Sonnet', variants: ['low', 'medium', 'high'], default_variant: 'medium', weight: 'medium', fast: false, tokens_per_second: null },
    { key: 'claude-opus-5.5', label: 'Opus', variants: ['low', 'high', 'max'], default_variant: 'high', weight: 'heavy', fast: false, tokens_per_second: null },
  ],
  hardware: ['cpu', 'gpu'],
  harnesses: [{ key: 'opencode', label: 'OpenCode', description: '', features: ['subagents'] }],
  agent_setups: [
    { key: 'single', label: 'Single', description: '', requires_orchestrator: false },
    { key: 'duo', label: 'Duo', description: '', requires_orchestrator: true },
  ],
  briefings: [
    { key: 'ask_first', label: 'Ask first', description: '' },
    { key: 'start_now', label: 'Start now', description: '' },
  ],
  apps: [{ key: 'libreoffice-calc', label: 'LibreOffice Calc', category: 'office' }],
  defaults: {},
  template_royalty_hold_days: 7,
  billing_enabled: true,
} as unknown as Catalog
