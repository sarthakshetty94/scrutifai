export interface MedallionLayer {
  key: string
  speed: number
  reverse: boolean
  options: Record<string, string>
}

export interface MedallionParts {
  background: string
  rules: string
  layers: MedallionLayer[]
  icons: Record<string, Record<string, string>>
}

export interface MedallionConfig {
  model: string
  reasoning?: string | null
  agent_setup: string
  orchestrator_model?: string | null
  orchestrator_reasoning?: string | null
  hardware: string
  subagents: boolean
  knowledge: boolean
  briefing: string
  preferred_app?: string | null
}

// The slice of the catalog that selection() reads. api.ts's Catalog fits it.
export interface MedallionCatalog {
  models: { key: string; default_variant: string | null }[]
  agent_setups: { key: string; requires_orchestrator: boolean }[]
}

export type LiveState = 'connecting' | 'connected' | 'reconnecting' | 'lost'
