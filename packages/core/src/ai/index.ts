/**
 * TinyPivot Core - AI Data Analyst
 * Exports for AI-related functionality
 */

// Demo mode
export {
  DEMO_DATA_SOURCES,
  DEMO_SCENARIOS,
  DEMO_SCHEMAS,
  findDemoResponse,
  getDefaultDemoResponse,
  getDemoSchema,
  getInitialDemoData,
} from './demo.js'

export type { DemoScenario, DemoTrigger } from './demo.js'

// Prompt engineering
export {
  buildResultsSummary,
  buildSystemPrompt,
  buildUserMessage,
  extractSQLFromResponse,
  stripSQLFromContent,
  validateSQLSafety,
} from './prompts.js'
// Session management
export {
  addMessageToConversation,
  createAssistantMessage,
  createConversation,
  createSystemMessage,
  createUserMessage,
  deserializeConversation,
  generateMessageId,
  generateSessionId,
  getConversationStats,
  getLatestConversationData,
  getMessagesForAPI,
  serializeConversation,
  setConversationDataSource,
  trimConversation,
} from './session.js'
