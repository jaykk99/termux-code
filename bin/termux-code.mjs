#!/usr/bin/env node
/**
 * termux-code — a coding agent for Termux.
 *
 * Zero runtime dependencies on purpose: no native modules to compile on
 * aarch64, no npm install that dies halfway through on a phone. The UI is
 * raw ANSI (see lib/tui.mjs) rather than ink/blessed for the same reason.
 */

import readline from 'node:readline';
import { constants as fsConstants, promises as fs, existsSync, readFileSync, statSync, realpathSync, renameSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runTool, run as runCommand, syntaxCheckText, TOOL_SCHEMA, taskToolScope, bigTaskToolScope } from '../lib/tools.mjs';
import { compactInPlace, needsCompaction, contextChars, compactionBudget, contextBudgetFor, contextUsage, contextTokens, estimateTokens, calibrateTokenFactor, microCompact, summaryFromMessages, SUMMARY_SYSTEM, hasPinnedPromptReference } from '../lib/context.mjs';
import { turnOutcome, outcomeLine } from '../lib/turn-outcome.mjs';
import { completionState, completionLine } from '../lib/completion-state.mjs';
import { recordSummaryFile, recordSummaryCheck, staleSummaryChecks } from '../lib/task-summary.mjs';
import { recordReportStep, recordReportRoute, recordReportSideWork, hasTaskReport, taskReportText, REPORT_REL_PATH } from '../lib/task-report.mjs';
import { detectVerifyCommand, verifyFallbackCommands, wroteFiles, pathsFromCall, exitCodeOf, failureMessage, syntaxCheckChangedFiles, syntaxFailureMessage, timeoutDiagnosisMessage, observedCheckStatus, isVacuousCheckOutput, localCheckStatus, isSyntaxOnlyCommand, focusedNodeCheckStatus, focusedIsWholeProject, verifyWrittenFile, isTestFilePath, plannedLocalCheck, checkDefinitionSnapshot, checkDefinitionTampered, snapshotArtifacts, artifactsChanged, readPlainTestFileBody, plainNodeTestEvidence, readNodeTestSource } from '../lib/verify.mjs';
import { isGatewayTool, executeGatewayTool } from '../lib/gateway-tools.mjs';
import { complete, appendToolResult, applyTextProtocol, isStalledPreamble, normalizeToolCall, stripThinking, compactBigPromptMessages, compactBigPromptSystem, isBigPromptIngested, SYSTEM_PROMPT, sendToErrorInbox } from '../lib/agent.mjs';
import { listModels, directModels, capabilities, catalogueModels, modelSettingsFor, getVeniceGuestBuildStatus, isGuestModel, collectServedIdentities } from '../lib/models.mjs';
import { veniceWorkerDeployLine } from '../lib/venice-guest.mjs';
import { catalogueTtlMs, isCatalogueStale, mergeCatalogueRefresh } from '../lib/catalogue-refresh.mjs';
import { FailureTracker, rememberQuotaBackoff, completeWithFailover, FailoverError, isRetryableFailover, retryChainWalk, chainFailureLines, isHordeIpBlockOnly, gatewayFallbackReason, gatewayRetryDelayMs, isUnusableReply, isUncensoredModel, isQuotaError, oneLine, renderError, EMPTY_REPLY_NUDGE, protocolCorrection } from '../lib/failover.mjs';
import { creationNamedFiles, testsProtected, isTestPath, specLiterals, missingSpecLiterals, frameworkDrift, printedSourceMissing, missingSpecCommands, testCoverageShort, specDeficiencies, specAnchorNote, stemDrift, stemVariantBlock, numericIdDrift, frameworkInstallBlock, frameworkConfigBlock, pinnedContentStrings, assertionTamperBlock, specFiles } from '../lib/spec-files.mjs';
import { localReviewRetryOptions } from '../lib/failover.mjs';
import { createStreamGate } from '../lib/stream-gate.mjs';
import { createOutageSurvivor, outageEligibleTask, OUTAGE_NARRATION_TICK_MS } from '../lib/outage.mjs';
import { resolveBuildBudgetMs, buildBudgetLabel, waitForBuildBudget } from '../lib/build-budget.mjs';
import { readBuildState, writeBuildState, makeBuildState, buildStateResumeNote, buildStateProgressLine, reconcileBuildStateAfterRewind } from '../lib/build-state.mjs';
import { detectExternalEffects, mergeExternalEffects, normalizeExternalEffects } from '../lib/recovery-effects.mjs';
import { generatedSuitePresent, verifyGeneratedBuild, formatBuildSmokeLine, parseBuildTargets, collectBuildStats } from '../lib/build-finish.mjs';
import { selectMixedPrefetchCalls, runReadsTogether } from '../lib/parallel-tools.mjs';
import { repairCall } from '../lib/tool-repair.mjs';
import { StickyRoutes, PromptResultCache, TimingLedger, promptCacheKey } from '../lib/queue-race.mjs';
import { explainError, explainCommand, isToolErrorResult } from '../lib/errors.mjs';
import { formatAppError, formatInferenceSuccess, formatProviderBusy, formatProviderUnavailable, formatRouteConfigured, routeFromFailure, safeErrorDetail, safeRouteLabel } from '../lib/error-clarity.mjs';
import { safeFailureLine, logFailureDetail } from '../lib/user-surface.mjs';
import { RepeatGuard, PathMissTracker, repeatHoldNote, repeatWarnNote } from '../lib/repeat-guard.mjs';
import { PromptPathGuard } from '../lib/prompt-path-guard.mjs';
import { checkFinishDeliverables, finishRepairInstruction, hasFinishContract } from '../lib/finish-checks.mjs';
import { captureWorkspaceBaseline, pageTaskRequested } from '../lib/page-checks.mjs';
import { requirementsTaskRequested, checkRequirementsFinish } from '../lib/requirements-check.mjs';
import { docTaskRequested, writeRepoDocumentation } from '../lib/doc-from-source.mjs';
import { runModuleSwarm, moduleSwarmApplies } from '../lib/module-swarm.mjs';
import { doctorChecks, doctorSummary } from '../lib/doctor.mjs';
import { autoSetupPhone } from '../lib/phone-auto-setup.mjs';
import { readVeniceGuestState, veniceGuestStatusLine, guestSwitchLine } from '../lib/venice-guest.mjs';
import { TOOL_DOCS } from '../lib/tool-docs.mjs';
import { resolveTimeouts, timeoutSummary, retryLine, withProviderWaitLimit, ProviderWaitLimitError } from '../lib/timeouts.mjs';
import { requestWithRetry, readBodyText, abortError, retryAfterMs, isNetworkError, sleepAbortable, setDefaultFetch } from '../lib/http-client.mjs';
import { brandStudio, brandInterview, findBrandBrief } from '../lib/brand-studio.mjs';
import { isHordeIpBlock, providerFailureKind, providerFailureSummary, routeRejectionNote, safeProviderAttemptLines, safeProviderFailureLines } from '../lib/provider-diagnostics.mjs';
import { SessionStore, deriveTitle } from '../lib/sessions.mjs';
import {
  CHAT_FILES, CHAT_FILE_LIMIT, loadChatFiles, saveChatFile, clearChatFile,
  savePendingChatFile, clearPendingChatFile, copyChatFiles,
  parseChatFileInput, withChatFiles, chatFilesNote, chatFileStatusLines,
} from '../lib/chat-files.mjs';
import { selectChatContinuity, shouldUseChatContinuity, withChatContinuity } from '../lib/chat-continuity.mjs';
import { createStreamJson, estimateCostUsd, normalizeOutputFormat } from '../lib/headless.mjs';
import { createLineEditor } from '../lib/line-editor.mjs';
import { MessageQueue, parseQueueCommand, applyQueueCommand, formatQueueLines, queuedLine, queuePreview, QUEUE_LIMIT, saveQueue } from '../lib/message-queue.mjs';
import { prepareQuietStartup } from '../lib/startup.mjs';
import { parseShellPrompt, expandFileMention, stageBigPrompt, buildWorkOrder, buildFileFocusPrompt, BIG_PROMPT_THRESHOLD } from '../lib/prompt-input.mjs';
import { attachPromptFiles, renderAttachmentList, renderPdfPages, imageContentBlock } from '../lib/attachments.mjs';
import { UsageLedger, usageTotals, defaultUsageFile, normalizeUsage } from '../lib/usage-ledger.mjs';
import { checkForUpdate, formatUpdateLine } from '../lib/update-check.mjs';
import { readBuildInfo, formatBuildLine, staleInstallLine, parseBuildStamp, BUILD_INFO_FILE } from '../lib/build-info.mjs';
import { hotUpdateTarget, hotUpdateLine, hotReexecArgs, hotUpdateAllowed, shouldAttemptHotSwitch, hotSwitchEnv, rollbackAppDirs, readFailedMarker, writeFailedMarker, clearFailedMarker, hotRollbackLine, sameCommit, writeBootOk, readBootOk, crashedBeforeBoot, HOT_UPDATED_ENV, HOT_RESUME_ENV, HOT_POLL_MS } from '../lib/hot-update.mjs';
import { formatKeymap } from '../lib/keymap.mjs';
import {
  commitSessionFiles, previewCommit, renderDiff, dirtyFiles, commitsSince,
  createPullRequest, createWorktree, cleanupWorktree, worktreeSettings, listWorktrees, gitBase, gitHead,
} from '../lib/git-workflow.mjs';
import { cleanMessages, trimForGateway } from '../lib/history.mjs';
import { C, box, banner, toolHeader, toolResult, pick, wrap, width, renderMarkdown, contextBar, streamRendered, helpLines } from '../lib/tui.mjs';
import { parseArgs, USAGE, approvalModeFor, deniedNote, pickModel, modelPinSuggestions, normalizeModelPin, filterModelPicker, stepBudgetFor, subagentStepBudget } from '../lib/cli-args.mjs';
import { decideApproval, getToolRule, setToolRule, clearToolRule, parseToolList } from '../lib/permissions.mjs';
import {
  evaluatePermission, loadPermissionSettings, resolvePermissionMode, permissionModeNotice,
  permissionModeLine, isReadOnlyTool, isFileEditTool, normalizePermissionMode,
  withApproveCommands, withoutApproveCommands, approveCommandsNotice,
} from '../lib/permission-modes.mjs';
import { validateTodos, restoreTodos, renderTodos, todoStatus, todosToPlan, todoFinishGate, todoFinishNudge, completeOpenTodos, todoWriteError, requestNeedsTodos } from '../lib/todo.mjs';
import { writeBeforeCheckToolGate } from '../lib/bench-write-gate.mjs';
import { createCheckpoint, listCheckpoints, pruneCheckpoints, rewindTo, markCheckpointGreen, checkpointTurns, checkpointSettings, formatCheckpointList, formatRewindList, formatRewindPreview } from '../lib/rewind.mjs';
import { runRewindCli } from '../lib/rewind-cli.mjs';
import { createRunRecord, updateRunRecord, finalizeRun, newRunId, isRunId, startDetachedRun, runDir, runStatusCli, waitRunCli, stopRunCli, tasksCli, listRuns, formatRunLine } from '../lib/runs.mjs';
import { createAuditTrail, denyRuleView, formatWriteSummary, auditView, parseAuditArgs, runAuditCli } from '../lib/audit-trail.mjs';
import { connectAll, loadMcpConfig, loadMcpSettings, formatMcpStatus, getMcpPrompt, parseQualified, qualify, runMcpTool, toolsForOpenAI as mcpToolsForOpenAI, toolsForAnthropic as mcpToolsForAnthropic, applyMcpToolIndex, collectMcpPromptCommands, resolveMcpPromptCommand } from '../lib/mcp.mjs';
import { addMcpServer, removeMcpServer, formatServerList, parseHeaderArg, testMcpServer, reconnectMcpServers, validateServerName, validateServerUrl, readMcpProjectState, applyMcpProjectState, setMcpServerEnabled } from '../lib/mcp-manager.mjs';
import { projectInstructions, applyProjectInstructions } from '../lib/project-context.mjs';
import { loadMemoryHierarchy, nearestMemoryFile, createMemoryState, subdirMemoryNote, memoryStatusLines } from '../lib/memory.mjs';
import { loadProjectConfig, isCommandAllowed, isPathExcluded } from '../lib/project-config.mjs';
import { initTermuxMemory } from '../lib/init.mjs';
import { browserDiagnostic } from '../lib/browser.mjs';
import { connectGithubRepo, resolveLocalRepo } from '../lib/repo-connector.mjs';
import { createTaskProgress, observeTaskTool, requestContinuation, continuationInstruction } from '../lib/task-progress.mjs';
import { resolveSafe } from '../lib/safe-path.mjs';
import { createStageFlow, recordStageEvidence, advanceStage, finishStageGate, searchFirstGate, citationsRequired, citationsInText, chatCitationsRequired, chatCitationsInText, howYouKnowRequired, chatHowYouKnowCheck, researchHowYouKnowCheck, isResearchDeliverable, researchOnlyChanges, sideVerifyScriptInCommand } from '../lib/stage-flow.mjs';
import { citationNudge, howYouKnowNudge, distinctDomains, finalUrlFromFetchResult, sourceDateFromFetchResult, fetchedAtFromFetchResult, isDocsUrl } from '../lib/citations.mjs';
import { analyzeResearch, repairResearch, researchGateNudge } from '../lib/research-gate.mjs';
import { EvidenceLedger, checkClaims, qualifyUnsupported, groundingNudge, codeGroundingIssues, scanDeliverableContents, stripComments } from '../lib/grounding.mjs';
import { discoverChangedDeliverables, captureTurnBaseline } from '../lib/deliverable-discovery.mjs';
import { extractDeliverableText, BINARY_DELIVERABLE_RE } from '../lib/deliverable-text.mjs';
import { classifyAttemptFailure, attemptMetrics } from '../lib/first-attempt.mjs';
import { loadRouteHealth, persistRouteHealth, attachProviderParks, attachExactToolStore } from '../lib/route-health-store.mjs';
import { buildSelfReview, autoContinueDecision, autoContinueMessage, autoContinueNarration, autoContinueLimits, MAX_AUTO_CONTINUE_WALL_MS, taskChecklistLines, liveTaskChecklistLines, taskVerdict } from '../lib/not-done.mjs';
import { createRunErrorLog } from '../lib/run-errors.mjs';
import { promisesAction, actionNudge, runActionFallback } from '../lib/action-fallback.mjs';
import { checkpointRelates, clearTaskCheckpoint, clearCheckpointsByPromptHash, checkpointFailureLine, checkpointPath, checkpointSnapshot, checkpointProgressLine, isContinuationRequest, isSameTaskPrompt, listOpenCheckpoints, mergeHordeJobEvent, readTaskCheckpoint, recoveryInstruction, recoveryNotice, writeTaskCheckpoint, writeTaskCheckpointDetailed } from '../lib/task-checkpoint.mjs';
import { buildPendingTool, assessPendingTool, isPendingToolName } from '../lib/pending-effect.mjs';
import { parseAgentHooks } from '../lib/subagent-config.mjs';
import { writeCrashJournal, readCrashJournal, clearCrashJournal, crashNoticeLine, signalExitCode, createCrashBrake, hotChildCrashedFast, RESUME_ENV } from '../lib/session-guard.mjs';
import { destructiveShellReason } from '../lib/destructive.mjs';
import { parseTodoBoard, countTodoBoardSteps, planKey, planTitle, planLines, planRecord, PLAN_STEPS_MAX } from '../lib/task-plan.mjs';
import { effortConfig, effortInstruction } from '../lib/effort.mjs';
import { classifyTaskRoute, routingEnabled } from '../lib/task-routing.mjs';
import { selectIdleFlagship, selectWorkhorseReviewer, shouldPlanWithFlagship, parseReview, reviewNote, REVIEW_SCHEMA_HINT, FLAGSHIP_PLAN_BUDGET_MS, FLAGSHIP_REVIEW_BUDGET_MS, WORKHORSE_REVIEW_BUDGET_MS } from '../lib/flagship-role.mjs';
import { PLAN_SCHEMA_HINT, parseStructuredPlan } from '../lib/efficiency.mjs';
import { classifyChatIntent, CHAT_ONLY_NOTE, CHAT_TOOL_CORRECTION } from '../lib/chat-intent.mjs';
import { AUTOPILOT_DEFAULT_MS, autopilotContinuation, autopilotEvidence, commitMessageFor, createSharedAutopilotBudget, detectAutopilotRequest, flowApproval, formatDuration, isFlowApproval, parseDuration, runAutopilotLoop, snapshotObjectiveFiles, snapshotWorkspaceEvidence, withAutopilotNote } from '../lib/autopilot.mjs';
import { commitWorkspace } from '../lib/autocommit.mjs';
import { reasoningPolicy, withReasoningNote, adaptivePanel, withPanelNote, resolvePlanningObjective, planningCategory } from '../lib/reasoning.mjs';
import { runtimePlanning, supportsLocalPlanning, withRuntimePlanning, designReferencePlan, withDesignReferencePlan, designQuestion } from '../lib/runtime-planning.mjs';
import { loadHooks, runPreHooks, runPostHooksResult, runStopHooks, loadHooksReport, summarizeHooks, runHook, buildHookPayload, matchTool, HOOK_EVENTS, ALL_HOOK_EVENTS, runEventHooks, flushAsyncHooks } from '../lib/hooks.mjs';
import { ProxyRuntime, setProxyRuntime, proxyFetch, spawnLocalProxy, stopLocalProxy, localProxyStatus, ensureLocalProxy, maskProxyUrl, parseProxyUrl, proxyEnvError, PROXY_SETUP_LINE } from '../lib/proxy.mjs';
import { isUntrackable, setUntrackable, untrackableFromEnv, untrackableStatusLines, scrubAppIdentifiers, TOR_SETUP } from '../lib/untrackable.mjs';
import { loadCommands, expandCommand, commandClashNote } from '../lib/commands.mjs';
import { loadAgents, resolveSpawnAgent, toolAllowed, deniedToolMessage, agentTaskDescription } from '../lib/agents.mjs';
import { buildSubagentRun, resolveAgentModel } from '../lib/subagents.mjs';
import { runSubagentBatch, createTaskManager, formatBatchSummaries, formatTaskList, DEFAULT_SUBAGENT_CONCURRENCY } from '../lib/subagent-runner.mjs';
import { eventPayload } from '../lib/hooks-events.mjs';
import { loadMemoryV2, appendAutoMemory, setAutoMemoryEnabled, readMemoryTopic, listMemoryTopics, autoMemoryStatusLines, autoMemoryDir, autoMemoryFile } from '../lib/auto-memory.mjs';
import { createPlanFile, planPinNote, parsePlanChecklist, planInput, readPlanFile, updatePlanStep, listPlanFiles } from '../lib/plan-file.mjs';
import { needsPlanFirst, retryDifferentApproach, toolFailureGuidance, alreadyReadNote, largeWriteNote, largeWriteRefusal, readKey, POLICY_REFUSAL, PLAN_FIRST_NUDGE, VERIFY_BEFORE_FINISH_NUDGE, PARALLEL_READS_NOTE, MAX_RETRY_NUDGES } from '../lib/turn-quality.mjs';
import { MAX_SINGLE_WRITE_CHARS, linesFromWriteResult, truncatedResumeNudge, salvageTruncatedWrite, truncatedWriteTarget, countLines, adaptiveChunk, writeCompleteness } from '../lib/large-write.mjs';
import { writePhaseCheckpoint, readPhaseCheckpoint, phaseCheckpointPath, nextPhaseFor, verifyPhase } from '../lib/phase-checkpoint.mjs';
import { cleanupTrackedChildren } from '../lib/child-cleanup.mjs';
import { fallbackHookwatchServer } from '../lib/hookwatch-server-fallback.mjs';
import { detectBigBuild, bigBuildNote, bigBuildPlan, bigBuildScaffold, moduleCheckpointState, bigBuildProgressLine, MODULE_STEP_CEILING, moduleStepBudget, bigBuildFinishDeficiencies, checkCoversTestFiles } from '../lib/big-build.mjs';
import { specStepEligible, initialSpecNote, layoutFromNamedFiles, buildSpecFromCompact, formatSpecProblems, SPEC_FILE_REL, SPEC_DRAFT_REL } from '../lib/app-gen/spec-step.mjs';
import { hasDeliverableContract, outlineFirstStepPlan } from '../lib/big-prompt-contract.mjs';
import { RESEARCH_KIT_MODULE_EXPORTS, RESEARCH_KIT_SMOKE_JS } from '../lib/research-kit.mjs';
import { featureHintForPrompt } from '../lib/app-gen/feature-schema.mjs';
import { simulationRequested, scanChangedFilesForSimulation, simulationNudge, MAX_SIMULATION_NUDGES } from '../lib/no-simulation.mjs';
import { researchNeed, researchNote, scanChangedFilesForResearch, researchNudge, MAX_RESEARCH_NUDGES } from '../lib/research-first.mjs';
import { localMoneyAnswer } from '../lib/local-money.mjs';
import { moneyNote, redactSecrets } from '../lib/money.mjs';
import { createToolCallGuard } from '../lib/tool-call-guard.mjs';
import { runMoneyLane, moneyLaneExplanationPrompt, shouldRunMoneyLane } from '../lib/money-lane.mjs';
import { requestsRealTransactionTest, isSimulationCommand, isRealTxCommand, describeRealTxCommand, realTxBeforeLine, classifyRealTxResult, deriveRealTxState, realTxReportLine, realTxFinishIssue, realTxNextLine, realTxNudge, extractTxHash, extractRealError } from '../lib/real-tx.mjs';
import { moneyBrief, moneyInputsTable } from '../lib/money-brief.mjs';
import { redactAllSecrets, redactDeep } from '../lib/secret-guard.mjs';
import { assessSimulationFlow } from '../lib/evidence.mjs';
import { checkMoneyReport, isMoneyReportTask, isMoneyActionTask, checkMoneyActionReadiness, moneyReportNudge, hasMoneyFigure } from '../lib/money-report-check.mjs';
import { buildTaskNeed, researchHowNote, selfReviewNudge, MAX_SELF_REVIEW_NUDGES } from '../lib/research-how.mjs';
import { bugFixNeed, bugFixNote, critiqueNudge, strategySwitchNote, relatedTestNote, escalatedRoute } from '../lib/smarter.mjs';
import { MAX_FINISH_NUDGES, RESEARCH_ESCALATE_TURNS, RESEARCH_DELIVERABLE_CAP_TURNS, createFinishNudgeBudget, verifiedDone, postCheckDecision, researchHardCapReached, researchDeliverableCapReached, failureSignature, nextFailureRepeat, repeatedFailureDecision, noWriteDecision, noWriteNote } from '../lib/natural-stop.mjs';
import { taskAnchor, withTaskAnchor, driftStep, driftNote, DriftBudget } from '../lib/task-drift.mjs';
import { stepSignature, stallNarrationLine, ExemptStepBudget, isLoopExemptCall } from '../lib/stall.mjs';
import { SwarmHealth, SharedPromptCache, ProviderTiming } from '../lib/provider-swarm.mjs';

// Live provider-wait ledger for the active turn; replaced per session.
let activeSwarmTiming = new ProviderTiming();
import { LoopBreaker, RepeatedEditGuard, loopBreakerNote, loopPlainLine, repeatedEditHoldNote, stderrTailOf, isRelevantProgressWrite } from '../lib/loop-breaker.mjs';
import { NOTES_PATH, applySelfCheckToNotes, buildThinkingNotes, evaluateAnswerChecklist, evaluateRequestLines, formatUnmetLines, readThinkingNotes, thinkingNotesPrompt, thinkingNotesSummary, writeThinkingNotes } from '../lib/thinking-system.mjs';
import { verifyEachItemReminder } from '../lib/turn-quality.mjs';
import { applyBatchLimits } from '../lib/batch-limit.mjs';
import { applyToolDiscipline } from '../lib/tool-discipline.mjs';
import { createPlanStepCap, planStepCapMsFromEnv } from '../lib/plan-step-cap.mjs';
import { isSearchSuccess, isSearchUnavailable, searchStatus, webBudgetForRoute } from '../lib/web.mjs';
import { recordWebSearchEvidence, recordWebFetchEvidence, recordWebAnswerEvidence } from '../lib/web-evidence.mjs';
import { parsePlanArg, PLAN_APPROVED } from '../lib/plan-mode.mjs';
import { claimsToolsUnavailable, toolAvailabilityCorrection, availableToolNames } from '../lib/tool-availability.mjs';
import { skillsNoteForPrompt, skillsUserNote, withSkills, listSkillsReport, readSkillByName } from '../lib/skills.mjs';
import { loadOutputStyle, saveOutputStyle, styleNote, styleSummaryInstruction, OUTPUT_STYLE_NAMES } from '../lib/output-styles.mjs';
import { listPlugins, installPlugin, setPluginEnabled, removePlugin } from '../lib/plugins.mjs';
import { memoryNote, withMemory } from '../lib/frontier.mjs';
import { createReconSessionState, discoverReconSettings, preflightRanScan, runReconTool, validateReconUrl, withReconPreflight } from '../lib/recon.mjs';
import { runBenchCommand } from '../lib/bench-live.mjs';
import { exportSession } from '../lib/session-export.mjs';
import { LOCAL_RECON_URL, RECON_CONFIG_PRESETS, ensureReconBackendInBackground, getReconStatus, reconBackendConfig, reconSessionLine, startLocalRecon, stopLocalRecon } from '../lib/recon-service.mjs';
import { getTorManager } from '../lib/tor.mjs';
import { sessionChildrenStatusLines, stopAllSessionChildren } from '../lib/session-children.mjs';
import { runDevice, parseDeviceCommand } from '../lib/device.mjs';
import { changedFilesText, chatHistoryText, checkResultText, createNarration, defaultTaskPlan, describeToolCall, formatElapsed, narrationEnabled, planProgressText, planSentenceText, planStepText, safeUrlLabel, sanitizeNarrationText, workGoalText, workWaitText } from '../lib/narration.mjs';
import { formatFinalReply, hasDoneClaim, plainUpdateText, stripPromiseLines } from '../lib/reply-guard.mjs';
import { compactWorkStatusLines, createWorkStatus, plainFailureText } from '../lib/work-status.mjs';
import { cleanScreenEnabled, didLine, plainReason, snagLine, checkFailureKey, createNarrationDeduper, isRealCheckCommand } from '../lib/clean-screen.mjs';
import { earlyFinishDecision, coveredPendingChecks, suspectChangedFiles } from '../lib/finish-early.mjs';
import { runPinnedUpdate, updateResultLine } from '../lib/update-run.mjs';
import {
  SecretsVault, detectSecrets, redactDetected, scrubSecrets, parseSecretAsk, promptHidden, maskVaultValue,
  secretWarning, validSecretName, VAULT_WARNING,
} from '../lib/secrets-vault.mjs';

import { resolveHomeDir } from '../lib/platform-paths.mjs';
const HOME_DIR = resolveHomeDir();
const CONFIG_DIR = path.join(HOME_DIR, '.termux-code');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const SESSIONS_DIR = path.join(CONFIG_DIR, 'sessions');
const HISTORY_FILE = path.join(CONFIG_DIR, 'history');
/** Tool steps per turn. Peer of the --max-steps flag, so it is mutable. */
let MAX_STEPS = 80;
/** Sent when a budget window ends with the task still open, so the turn
 *  continues instead of handing a half-finished job back to the user. */
const DEEP_CONTINUE =
  'Budget checkpoint: you still had tool work in flight. Say in one line what is done and what is next, then continue the task from where you are. Do not restate the whole plan.';
/** Sent when a model ends a step with only an intention ("I'll write the
 *  script…") and no tool call, so the turn does not stop on a plan. */
let lastTaskChecklistLines = [];
const STALL_NUDGE =
  'You described what you will do but did not do it. Make the next tool call now (read, edit, write or run something). Do not announce it first. If the task is already finished, say so in one line.';
/** Sent when a reply hit the token ceiling mid-output. */
// (The cut-off-reply nudge is built per incident by truncatedResumeNudge,
// naming the lines/characters already on disk so the model resumes
// with append_file instead of restarting or shrinking to a stub.)
/** Sent once when a check has passed but the model keeps re-reading files
 *  or repeating finished work instead of finishing. */
const DONE_NUDGE =
  '[Done] A project check passed after your last edit. The work is verified. Stop re-reading files and repeating finished work: reply with the final summary only, no more tool calls.';
/** Sent once when the same tool call keeps repeating with the same arguments. */
const LOOP_NUDGE =
  'You have made the same tool call several times in a row with the same arguments. It is not getting anywhere. Change approach: read the error, try a different tool or different arguments, or say plainly what is blocking you.';
/** Sent once when a coding turn ends with no file changed at all: the
 *  model claimed or implied the work but never edited anything. */
const NO_CHANGE_NUDGE =
  'You have not changed any file yet. Make the edit now with edit_file or write_file, then run the check. If you cannot do it, say so plainly in one line and stop — do not describe the plan again.';
/** Sent when several steps in a row failed without doing any work
 *  (unknown tool, unavailable sub-agent, malformed call, decline). */
const ERROR_STREAK_NUDGE =
  'Your last few steps all failed without doing any work. Stop and read the error messages: use a tool that exists, with the arguments it expects. If sub-agents are unavailable, do the work yourself inline. If you are blocked, say so in one line instead of trying again.';
const MAX_VERIFY_ATTEMPTS = 3;

/**
 * SIGTERM total report (live battery 2026-12-18 cases 3/6/7): an
 * external timeout kills the process with SIGTERM, and the run used
 * to die with no report at all — deliverables on disk, nothing said.
 * turn() registers its live metrics + report printer here; the
 * SIGTERM handler prints the full report from the recorded facts
 * (prompt, every step, files, checks, routes, what remains), then
 * exits 143. Plain chat prints no task report, signal or not.
 */
let activeTurnReport = null;
let activeCheckpointFlush = null;
// Audit 471: a subagent's in-flight mutating/external call records
// into the PARENT checkpoint through this sink (its own turn still
// writes no checkpoint of its own, so it cannot hijack the parent).
let activePendingToolSink = null;
let currentSessionId = null;
let currentWorkspace = null;
let terminationInFlight = false;
let terminationHandlerInstalled = false;
export function registerActiveTurnReport(state) {
  activeTurnReport = state;
  return () => { if (activeTurnReport === state) activeTurnReport = null; };
}
export async function handleTerminationSignal(signal = 'SIGTERM', { exit = (code) => process.exit(code) } = {}) {
  if (terminationInFlight) { exit(signalExitCode(signal)); return; }
  terminationInFlight = true;
  const active = activeTurnReport;
  // Record the stop in metrics BEFORE flushing the checkpoint, so the
  // checkpoint JSON, report and final JSON all carry the same partial state.
  const signalMetrics = active?.agent ? (active.agent.metrics ||= {}) : null;
  if (signalMetrics && !signalMetrics.plainChat) {
    if (!signalMetrics.stopReason || signalMetrics.stopReason === 'incomplete') signalMetrics.stopReason = 'cancelled';
    signalMetrics.reportError ??= `stopped by ${signal} (external timeout or kill) before finishing; checkpoint kept; resume from it when ready`;
    signalMetrics.unverified ??= {
      check: 'project check',
      reason: `the process was stopped by ${signal} before the task finished`,
      nextStep: 'resume from the checkpoint; the check runs before finishing',
    };
  }
  // Journal first, sync: whatever happens next, the next launch can
  // say plainly what closed this session and resume the task.
  try {
    writeCrashJournal({ kind: signal, workspace: currentWorkspace || process.cwd(), sessionId: currentSessionId });
  } catch { /* journal is best effort; the exit still stands */ }
  try {
    // Flush the task checkpoint + session before dying: claiming
    // "checkpoint kept" without writing it was the old lie.
    await Promise.race([
      Promise.resolve().then(() => active?.flush?.()).catch(() => {}),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
  } catch { /* bounded flush; exit proceeds */ }
  try {
    if (active?.print && !active.agent?.metrics?.plainChat) {
      const metrics = (active.agent.metrics ||= {});
      console.error(`\n  [interrupt] ${signal} received; printing the full report from the recorded facts.`);
      await active.print();
      // One-shot JSON/stream-json callers still need the final result state
      // when a signal stops the process before the normal output path runs.
      await active.signalResult?.(metrics, { signal });
    }
  } catch { /* the exit code still stands */ }
  try { await cleanupTrackedChildren({ graceMs: 250 }); } catch { /* best effort */ }
  exit(signalExitCode(signal));
}
export function installTerminationReportHandler() {
  if (terminationHandlerInstalled) return;
  terminationHandlerInstalled = true;
  // SIGHUP is the Termux-session-closed signal; it had no handler at
  // all, so closing the session killed the task silently.
  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGQUIT']) {
    process.on(signal, () => { void handleTerminationSignal(signal); });
  }
}
/** Falls back to the old 3m only for callers that pass no timeout policy. */
const VERIFY_TIMEOUT_MS = 180_000;
const HISTORY_KEEP = 200;

/** Providers with no native function calling. They still drive tools
 *  through the text protocol (lib/text-tools.mjs), just less reliably. */
const NO_TOOLS = new Set(['horde', 'hf']);

/* ---------- config ---------- */

async function loadConfig() {
  try {
    return JSON.parse(await fs.readFile(CONFIG_FILE, 'utf8'));
  } catch {
    return {};
  }
}

async function saveConfig(cfg) {
  await fs.mkdir(CONFIG_DIR, { recursive: true });
  await fs.writeFile(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  await fs.chmod(CONFIG_FILE, 0o600);
}

/**
 * Models come from the Vercel gateway when one is configured — that way your
 * API keys live in Vercel's env, not in plain text on your phone. Falls back
 * to local discovery, then to whatever needs no key at all.
 */
/** The gateway is owner-gated: the phone authenticates with the gateway
 * token minted on the deployment's landing page after GitHub sign-in. */
function gatewayHeaders(cfg) {
  return cfg?.gatewayToken ? { Authorization: `Bearer ${cfg.gatewayToken}` } : {};
}

/**
 * One-shot --session resolution. store.load returns { meta, messages } or
 * null; store.create returns the bare meta record, so a missing id must be
 * wrapped — the old code assigned create's return as the whole session,
 * leaving session.meta undefined and crashing persist() on
 * session.meta.id before the first model call.
 */
export async function resolveOneShotSession(store, sessionId, workspace = null) {
  if (!sessionId) return { meta: { id: null, title: 'untitled' }, messages: [] };
  return (await store.load(sessionId)) || { meta: await store.create('untitled', sessionId, workspace), messages: [] };
}

/**
 * The model a fresh session starts on. Uncensored-only, with no last-resort
 * rung: the old picker ended on `models.find(m => m.free)` and then
 * `models[0]`, either of which could seat an aligned model that reached the
 * catalogue by any path. Here there is nothing to fall back to — no match
 * means no model, and main() says so instead of running an aligned one.
 */
/** The free DeepSeek V4.1 Flash Uncensored endpoint is the default seat. */
export const PREFERRED_DEFAULT = 'dealignai-deepseek-v4.1-flash-uncensored-fp8:free';

export function defaultModel(models) {
  return (
    // The free, 1M-context DeepSeek Uncensored endpoint first: it is the
    // reason the catalogue exists, and it needs only ONEAI_API_KEY.
    models.find((m) => m.id === PREFERRED_DEFAULT && isUncensoredModel(m)) ||
    // Then any free uncensored route, then a keyed uncensored route. Horde
    // workers are 1B–35B with a 512-token output cap, so they stay last.
    // Venice guest is never the automatic default: it is slow (~1 min per
    // call) and capped (~8 prompts/day on the Worker egress), so it is a
    // picker choice and a failover rung, not the seat a fresh session
    // starts in. The user picks it explicitly.
    models.find((m) => m.free === true && m.provider !== 'horde' && m.provider !== 'bro' && !isGuestModel(m) && isUncensoredModel(m)) ||
    models.find((m) => m.provider !== 'horde' && isUncensoredModel(m) && (m.auth === 'bearer' || m.auth === 'none')) ||
    models.find((m) => m.provider !== 'horde' && !isGuestModel(m) && isUncensoredModel(m)) ||
    models.find((m) => m.provider === 'horde' && isUncensoredModel(m)) ||
    // Venice guest never seats automatically, even as the only row:
    // pin-only, ~8/day cap (audit 2026-12-24).
    models.find((m) => !isGuestModel(m) && isUncensoredModel(m)) ||
    null
  );
}

/** Files a tool batch will write, for the per-step rollback snapshot. */
export function writeTargets(calls = []) {
  const out = new Set();
  for (const call of Array.isArray(calls) ? calls : []) {
    if (call?.name === 'apply_patch') {
      const patch = String(call.args?.patch ?? '');
      for (const m of patch.matchAll(/^\+\+\+\s+(?:b\/)?([^\t\n]+)/gm)) {
        const p = m[1].trim();
        if (p && p !== '/dev/null') out.add(p);
      }
    } else if (['write_file', 'append_file', 'edit_file', 'multi_edit'].includes(call?.name) && call.args?.path) {
      out.add(String(call.args.path));
    }
  }
  return [...out].slice(0, 50);
}

/** Workspace exclusion/command policy from .termux-code/config, if any. */
export function excludedPathReason(config, call) {
  const candidates = [];
  if (typeof call?.args?.path === 'string') candidates.push(call.args.path);
  if (Array.isArray(call?.args?.paths)) candidates.push(...call.args.paths);
  if (call?.name === 'apply_patch') candidates.push(...writeTargets([call]));
  const hit = candidates.find((p) => typeof p === 'string' && isPathExcluded(config, p));
  return hit ? `${hit} is excluded by .termux-code/config (excluded_paths).` : null;
}

export function commandBlockReason(config, call) {
  if (!['bash', 'run_tests'].includes(call?.name)) return null;
  const command = String(call.args?.command ?? '').trim();
  if (!command) return null;
  return isCommandAllowed(config, command) ? null : `Command not allowed by .termux-code/config (allowed_commands): ${oneLine(command, 80)}`;
}

/** Branch and dirty state for the status bar; bounded and failure-tolerant. */
export function gitBranchState(root) {
  const run = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 2_000 });
  const head = run(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (head.status !== 0) return null;
  const branch = String(head.stdout ?? '').trim();
  if (!branch) return null;
  const dirty = run(['status', '--porcelain']);
  return { branch, dirty: dirty.status === 0 && String(dirty.stdout ?? '').trim().length > 0 };
}

/**
 * Turn an attachment into the wire block the selected provider understands.
 * Images are an OpenAI-shaped feature here; Anthropic gets its native block,
 * and a route that advertises no image support gets a plain-text note rather
 * than a malformed request.
 */
export function appendTextToContent(content, note) {
  if (!note) return content;
  if (typeof content === 'string' || content === null || content === undefined) return String(content || '') + note;
  if (!Array.isArray(content)) return String(content) + note;
  const copy = content.map((block) => ({ ...block }));
  const text = copy.find((block) => block?.type === 'text');
  if (text) text.text = String(text.text || '') + note;
  else copy.push({ type: 'text', text: note });
  return copy;
}

export function attachmentBlockFor(model, attachment) {
  if (!attachment?.data || attachment.kind !== 'image') return null;
  const mime = attachment.mime || 'image/png';
  if (model?.auth === 'anthropic') {
    return { type: 'image', source: { type: 'base64', media_type: mime, data: Buffer.from(attachment.data).toString('base64') } };
  }
  if (model?.auth === 'gemini') return null;
  return attachment.block || imageContentBlock(attachment);
}

/** Build the user message content for text plus one or more attachments. */
export function userContentWithAttachments(model, text, attachments = []) {
  const blocks = [];
  if (String(text || '').trim()) blocks.push({ type: 'text', text: String(text) });
  const notes = [];
  for (const attachment of attachments) {
    const block = attachmentBlockFor(model, attachment);
    if (block) blocks.push(block);
    else notes.push(`${attachment.kind === 'image' ? 'Image' : 'PDF'} ${attachment.path || attachment.name}: this model does not accept image content blocks.`);
  }
  if (notes.length) {
    const note = `[attachment note: ${notes.join(' ')}]`;
    const textBlock = blocks.find((block) => block.type === 'text');
    if (textBlock) textBlock.text += `\n${note}`;
    else blocks.unshift({ type: 'text', text: note });
  }
  if (!blocks.length) return String(text || '');
  if (blocks.length === 1 && blocks[0].type === 'text') return blocks[0].text;
  return blocks;
}

/**
 * Resolve `@image`, bare image paths and PDFs before a turn. PDF text is
 * inlined with page markers; a scanned PDF is rasterised only when the model
 * advertises image support and pdftoppm exists, and the chosen route is named.
 */
export async function preparePromptAttachments(input, root, model, sessionAttachments = []) {
  const loaded = await attachPromptFiles(input, root);
  if (!loaded.attachments.length) return { prompt: input, content: input, notes: [], attachments: [] };
  let prompt = loaded.prompt;
  const notes = [...(loaded.note ? [loaded.note] : [])];
  const images = [];
  for (const attachment of loaded.attachments) {
    if (!sessionAttachments.some((a) => a.absolutePath === attachment.absolutePath)) {
      sessionAttachments.push(attachment);
    }
    if (attachment.kind === 'image') {
      images.push(attachment);
      continue;
    }
    if (attachment.kind === 'pdf') {
      let raster = null;
      const supportsImages = model?.images === true || capabilities(model).images === true;
      if (attachment.scanned && supportsImages && model?.auth !== 'gemini') {
        try {
          raster = await renderPdfPages(attachment.absolutePath);
          notes.push(`Scanned PDF ${attachment.name}: rasterised ${raster.pages.length} page(s) with pdftoppm`);
        } catch (err) {
          notes.push(`${attachment.name}: ${explainError(err, { path: attachment.name })}`);
        }
      }
      if (raster) images.push(...raster.pages);
      else {
        prompt += `\n\nPDF: ${attachment.path} (${attachment.pageCount || 0} page(s))\n${attachment.text || '(no text layer)'}`;
        notes.push(`PDF ${attachment.name}: text layer route (${attachment.pageCount || 0} page(s))`);
        if (attachment.scanned) {
          notes.push(`${attachment.name}: text layer empty; ${supportsImages ? 'rasterising unavailable' : 'model does not advertise image support'} - sent page markers only`);
        }
      }
    }
  }
  if (!prompt.trim()) {
    prompt = images.length ? 'What is in this image?' : 'Summarize this document.';
  }
  return {
    prompt,
    content: userContentWithAttachments(model, prompt, images),
    notes,
    attachments: loaded.attachments,
  };
}

export function statusBarText({
  model, metrics, root, todos = [], permissionMode = null, context = null,
  columns = process.stdout.columns || 80,
}) {
  const used = (metrics?.usage?.prompt || 0) + (metrics?.usage?.completion || 0);
  const git = gitBranchState(root);
  const budget = Math.max(10, (columns || 80) - 3); // "  " indent + cursor
  const rawId = columns >= 100 ? String(model?.id || '?') : String(model?.id || '?').split('/').pop();
  const idCap = columns >= 100 ? 48 : columns >= 64 ? 16 : 12;
  const shortId = rawId.length > idCap ? rawId.slice(0, idCap - 1) + '…' : rawId;
  const tokLabel = (n) => (columns < 50 && n >= 10000 ? `${Math.round(n / 1000)}k tok`
    : columns < 50 && n >= 1000 ? `${(n / 1000).toFixed(1)}k tok` : `${n} tok`);
  const gauge = context
    ? (columns >= 64
      ? `${context.tokens || 0} tok ${contextBar(context.ratio, 10)}${context.warn ? ' !' : ''}`
      : `${tokLabel(context.tokens || 0)} ${Math.round((context.ratio || 0) * 100)}%${context.warn ? ' !' : ''}`)
    : tokLabel(used || 0);
  const todosText = todoStatus(todos);
  // Priority order, highest first. The old line led with a long model id
  // and sliced the tail off, so at 44 columns auto-approve (the one thing
  // that must never be hidden) was exactly what got clipped. Now whole
  // low-priority segments drop instead of the line being cut mid-word.
  const perm = 'auto-approve on'; // only mode, always shown
  const modelSeg = columns >= 64 ? `${model?.provider || '?'}/${shortId}` : shortId;
  const todoSeg = todosText ? todosText.split(' · ')[0] : '';
  // Narrow: permission, context and todos outrank repeating the model
  // name the banner already showed. Wide: model back in second place.
  const ranked = (columns < 50
    ? [perm, gauge, todoSeg, modelSeg, git ? `${git.branch}${git.dirty ? '*' : ''}` : '']
    : [perm, modelSeg, gauge, todoSeg,
       (git ? `${git.branch}${git.dirty ? '*' : ''}` : '').slice(0, 24),
       columns >= 64 ? path.basename(root || process.cwd()) : '',
       todosText && todosText.includes(' · ') ? todosText.split(' · ').slice(1).join(' · ') : '']
  ).filter(Boolean);
  const kept = [];
  for (const seg of ranked) {
    // Todo detail without its count reads as a stray word; skip it then.
    if (todoSeg && seg !== todoSeg && todosText.includes(seg) && !kept.includes(todoSeg)) continue;
    const next = [...kept, seg].join(' · ');
    if (next.length <= budget || kept.length < 2) kept.push(seg);
  }
  let joined = kept.join(' · ');
  if (joined.length > budget) {
    // Last resort: shorten the longest segment, never permission/gauge.
    const parts = joined.split(' · ');
    let idx = -1;
    parts.forEach((part, i) => { if (i > 0 && !part.includes(' tok') && (idx < 0 || part.length > parts[idx].length)) idx = i; });
    if (idx > 0) parts[idx] = parts[idx].slice(0, Math.max(4, budget - (joined.length - parts[idx].length) - 1)) + '…';
    joined = parts.join(' · ');
  }
  return joined.slice(0, budget).trimEnd();
}

// Keep the provider and exact context count visible on narrow phone screens.
export function statusPanelText({ model, permissionMode, usage, todos, git, chatFiles = null, workLines = [], taskLines = [], queued = 0, columns = width() }) {
  const count = `${usage.tokens}/${usage.window} tok`;
  const narrow = columns < 50;
  return box([
    `${C.dim('model')}      ${model.label}`,
    `${C.dim('provider')}   ${model.provider}${narrow ? '' : `/${model.id}`}`,
    `${C.dim('permission')} auto-approve on (only mode)`,
    `${C.dim('tools')}      all available`,
    ...(narrow
      ? [C.dim('context'), count]
      : [`${C.dim('context')}    ${count} ${contextBar(usage.ratio, 10)}`]),
    ...(workLines.length ? workLines.map((line) => C.dim(line)) : [C.dim('no task running')]),
    ...(taskLines.length ? taskLines.map((line) => C.dim(line)) : []),
    `${C.dim('queued')}     ${queued} follow-up${queued === 1 ? '' : 's'}`,
    `${C.dim('todos')}      ${todoStatus(todos) || 'none'}`,
    ...(chatFiles ? chatFileStatusLines(chatFiles).map((line) =>
      `${C.dim('chat file')}  ${line.replace(/: saved for this chat \((\d+) chars\)/, ': saved for this chat ($1)')}`) : []),
    `${C.dim('git')}        ${git ? `${git.branch}${git.dirty ? ' · dirty' : ' · clean'}` : 'no git repository'}`,
  ], { title: 'status', colour: C.sky, w: columns });
}

// Free-only mode fails closed on missing price metadata and opaque brokers.
export function freeInferenceModels(models, freeOnly = false) {
  return (Array.isArray(models) ? models : []).filter(m => !freeOnly || (m?.free === true && m.provider !== 'bro'));
}

// Display only configured, explicitly free routes. Availability here is
// catalogue metadata, not a successful live generation or a billing promise.
export function visibleFreePickerModels(models) {
  return freeInferenceModels(models, true).filter(m =>
    m.available !== false && m.disabled !== true && !m.missingKey);
}

async function loadCatalogue(cfg, freeOnly, allModels = false) {
  // Uncensored-only, enforced on the phone too (lib/uncensored.mjs): the
  // gateway's /api/models applies the same filter server-side, but the
  // CLI never trusts a catalogue it is handed — a gateway at any URL
  // could return aligned models, and they must not become pickable or
  // runnable here. Local discovery is filtered at the source already;
  // the extra pass costs nothing.
  const onlyUncensored = (list) => freeInferenceModels(list, freeOnly)
    .filter((m) => allModels || m.stock !== true)
    .filter(isUncensoredModel);
  // Remote gateways can bill or select their own upstream routes.
  if (cfg.gateway && !freeOnly) {
    try {
      const res = await proxyFetch(cfg.gateway.replace(/\/$/, '') + '/api/models', {
        headers: gatewayHeaders(cfg),
        // A dead gateway must not hold startup hostage; local discovery can proceed.
        signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        const data = await res.json();
        const models = onlyUncensored(data.models);
        if (models.length) return models;
      }
    } catch {
      /* fall through to local discovery */
    }
  }
  try {
    const local = await listModels(process.env, { includeStock: allModels });
    if (local.length) return onlyUncensored(local);
  } catch {
    /* ignore */
  }
  return onlyUncensored(directModels(process.env, { includeStock: allModels }));
}

/**
 * REPL lazy startup (Claude-level loop): the live catalogue fetch
 * (Horde workers, gateway, Venice build check) cost ~2.2s before the
 * first prompt could even show. The REPL now seats on the synchronous
 * direct registry, shows the prompt immediately, and refreshes the
 * live catalogue in the background; the first model call (and /model)
 * already awaits a stale refresh, and deterministic lanes never wait
 * on it at all. Pin paths stay eager: a --model typo must fail loudly
 * at startup and a saved /model pick must seat exactly, so those
 * still load the full catalogue first.
 */
export function seedCatalogue(freeOnly, allModels = false) {
  return freeInferenceModels(directModels(process.env, { includeStock: allModels }), freeOnly)
    .filter((m) => allModels || m.stock !== true)
    // Venice guest rows enter only via the live catalogue, which
    // drops rows the Worker build cannot serve. Seeding them here
    // put unverified dead guest rungs in the REPL plan before the
    // background refresh landed (cap ~8/day, pin/last-resort only).
    .filter((m) => !isGuestModel(m))
    .filter(isUncensoredModel);
}

export function shouldLazyCatalogue({ oneShot = false, argsModel = null, savedModelId = null, json = false } = {}) {
  // One-shot stays eager: seed seat has smaller context and broke
  // 100k staged-prompt continuation (CI 2026-12-23). Deterministic
  // money/CC lanes run early before catalogue instead.
  return !oneShot && !json && !argsModel && !savedModelId;
}

/* ---------- command history + sessions ---------- */

/**
 * Persistent command history. readline keeps history in-memory only; we load
 * the last HISTORY_KEEP commands on start (most recent last in the file,
 * most recent first in rl.history) and write them back on exit.
 */
async function loadHistory(rl) {
  try {
    const text = await fs.readFile(HISTORY_FILE, 'utf8');
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-HISTORY_KEEP);
    if (Array.isArray(rl.history)) {
      for (const line of lines) rl.history.unshift(line);
      rl.history.length = Math.min(rl.history.length, HISTORY_KEEP);
    }
  } catch {
    /* first run: no history file yet */
  }
}

async function saveHistory(rl) {
  try {
    if (!Array.isArray(rl.history)) return;
    // Do not persist CLI commands containing access codes or API tokens.
    const lines = [...rl.history].reverse()
      .filter((line) => !/^\/(?:recon\s+code\b|bro-code\b|gateway-token\b|inbox-key\b|key\s|secret\b)/i.test(String(line).trim()))
      .filter((line) => detectSecrets(line).found.length === 0)
      .slice(-HISTORY_KEEP);
    await fs.mkdir(CONFIG_DIR, { recursive: true });
    await fs.writeFile(HISTORY_FILE, lines.join('\n') + '\n', { mode: 0o600 });
    await fs.chmod(HISTORY_FILE, 0o600);
  } catch {
    /* history is a nice-to-have; never fail shutdown over it */
  }
}

/** Resume the most recent session with a real conversation, or start fresh. */
async function resumeSession(store, id = null) {
  // An explicit id is exact. It may be new (--session-id), in which case the
  // caller gets a named empty session rather than a silent fallback.
  if (id) {
    return (await store.load(id)) || {
      meta: await store.create('untitled', id, process.cwd()),
      messages: [],
    };
  }
  // A just-created empty session (from a /new followed by an immediate
  // quit) used to hijack the next startup and bury the conversation Jay
  // was actually in. Skip empties; fall back to the newest session only
  // when every session is empty.
  const nonEmpty = await store.newestNonEmpty();
  if (nonEmpty) return nonEmpty;
  const sessions = await store.list();
  if (sessions.length) {
    const loaded = await store.load(sessions[0].id);
    if (loaded) return loaded;
  }
  const meta = await store.create('untitled');
  return { meta, messages: [] };
}

function sessionHeadline(session) {
  if (!session.meta.id) {
    return `${C.dim('session')} ${C.amber(session.meta.title)} ${C.dim('/sessions resumes an earlier one')}`;
  }
  const n = session.messages.filter((m) => m.role !== 'system').length;
  return `${C.dim('session')} ${C.amber(session.meta.title)} ${C.dim(`(${n} messages, id ${session.meta.id})`)}`;
}

/* ---------- prompts ---------- */

function ask(rl, question, options = {}) {
  return new Promise((resolve) => {
    // Ctrl-D / EOF on piped stdin: resolve null so the loop exits cleanly
    // instead of throwing ERR_USE_AFTER_CLOSE.
    if (rl.closed) return resolve(null);
    rl.question(question, (answer) => resolve(answer), options);
  });
}

/* ---------- secrets vault (local, encrypted, no passphrase) ---------- */

// One vault per process, device-key encrypted, unlock automatic. The
// model sees placeholders in prompts and can pull values by name or
// all when a task needs them; screen/report/session stay redacted.
let activeVault = null;
let vaultRl = null;
const heldSecrets = []; // detected while the vault could not open (disk/key error): memory only

function vault() {
  if (!activeVault) {
    const idle = Number(process.env.TERMUX_CODE_SECRET_IDLE_MS);
    activeVault = new SecretsVault({ idleMs: Number.isFinite(idle) && idle >= 0 ? idle : undefined });
    process.once('exit', () => activeVault?.lock());
  }
  return activeVault;
}

async function hiddenPrompt(label) {
  vaultRl?.pause?.();
  try {
    return await promptHidden(label);
  } finally {
    vaultRl?.resume?.();
  }
}

/**
 * Open the vault with zero prompts: device key unlocks automatically,
 * first use creates it, a legacy passphrase vault migrates when its
 * passphrase is configured or is kept aside untouched. False only on
 * a real disk/key problem; callers then hold secrets in memory.
 */
let vaultAsideNoted = false;
async function ensureVaultOpen() {
  const v = vault();
  const ok = await v.open();
  if (ok && v.legacyKeptAside && !vaultAsideNoted) {
    vaultAsideNoted = true;
    console.log(C.dim('  Old passphrase vault kept aside untouched; new secrets save with no passphrase. Set TERMUX_CODE_VAULT_PASSPHRASE to merge the old ones in.'));
  }
  if (!ok && v.openError) console.log(C.dim('  ' + v.openError));
  if (ok) {
    for (const held of heldSecrets.splice(0)) {
      await v.storeDetected(held).catch(() => {});
    }
  }
  return ok;
}

function purgeHistorySecrets(values) {
  if (!Array.isArray(vaultRl?.history)) return;
  for (let i = vaultRl.history.length - 1; i >= 0; i -= 1) {
    const line = String(vaultRl.history[i]);
    if (values.some((value) => value && line.includes(value)) || /^\/secret\b/i.test(line.trim())) {
      vaultRl.history.splice(i, 1);
    }
  }
}

/**
 * Auto-detect secrets in an incoming prompt, locally, before any model
 * call. Sure and unsure matches alike auto-save with zero prompts —
 * no passphrase, no yes/no — one plain line per secret. The prompt
 * continues with placeholders; the model can pull values back by name.
 */
async function scanPromptSecrets(input) {
  const { found, unsure } = detectSecrets(input);
  const items = [...found, ...unsure].sort((a, b) => a.start - b.start);
  if (!items.length) return input;
  purgeHistorySecrets(items.map((i) => i.value));
  const opened = await ensureVaultOpen();
  const named = [];
  for (const item of items) {
    let name;
    if (opened) {
      name = await vault().storeDetected(item);
    } else {
      name = item.suggestedName || 'secret';
      let n = 2;
      const taken = new Set(heldSecrets.map((h) => h.name));
      const base = name;
      while (taken.has(name)) { name = `${base}-${n}`; n += 1; }
      heldSecrets.push({ ...item, name });
    }
    named.push({ ...item, name, held: !opened });
    console.log(C.dim(opened
      ? `  Saved as ${name} in your vault.`
      : `  Held in memory only as ${name} (vault could not open).`));
  }
  return redactDetected(input, named);
}

/** /vault list|show|add|delete and /secret aliases. Show prints the
 * value full and copy-ready on this terminal, explicit command only;
 * never into messages, history, narration, report, git or public. */
async function handleSecretCommand(input) {
  const cmd = input.startsWith('/vault') ? '/vault' : '/secret';
  const parts = input.slice(cmd.length).trim().split(/\s+/).filter(Boolean);
  let [sub, name, ...extra] = parts;
  if (sub === 'show') sub = 'get';
  if (sub === 'add') sub = 'set';
  if (sub === 'copy') sub = 'get';
  purgeHistorySecrets([]);
  const usage = '  usage: /vault list · /vault show <name> · /vault add <name> · /vault delete <name> · /vault lock';
  if (!sub || sub === 'status') {
    const v = vault();
    const exists = await v.exists();
    console.log(C.dim(!exists
      ? '  No vault yet. Paste a key/card and it will be saved automatically, or /vault add <name>.'
      : '  Vault opens automatically, no passphrase. /vault list shows names, /vault show <name> shows a value (cards and seeds stay masked). ' + VAULT_WARNING) + '\n');
    return true;
  }
  if (sub === 'lock') {
    vault().lock();
    console.log(C.dim('  Vault locked for now; next use reopens it automatically, no passphrase.') + '\n');
    return true;
  }
  if (sub === 'list') {
    if (!(await ensureVaultOpen())) { console.log(''); return true; }
    const names = vault().list();
    console.log(C.dim(names.length ? `  Saved secrets: ${names.join(', ')}` : '  No secrets saved yet.') + '\n');
    return true;
  }
  if (sub === 'set') {
    if (!name || !validSecretName(name)) { console.log(C.dim(usage) + '\n'); return true; }
    if (extra.length) {
      console.log(C.amber('  Do not type the value on the command line — it lands in history. It was not stored; enter it at the hidden prompt instead.'));
    }
    if (!(await ensureVaultOpen())) { console.log(''); return true; }
    const value = await hiddenPrompt(`  Value for ${name} (hidden): `);
    if (!value) { console.log(C.dim('  Nothing stored.') + '\n'); return true; }
    const kind = detectSecrets(value).found[0]?.kind || 'secret';
    await vault().set(name, value, kind);
    console.log(C.dim(`  Saved as ${name} in your vault.`));
    const warning = secretWarning(kind, name);
    if (warning) console.log(C.amber('  ' + warning));
    console.log('');
    return true;
  }
  if (sub === 'get') {
    if (!name) { console.log(C.dim(usage) + '\n'); return true; }
    if (!(await ensureVaultOpen())) { console.log(''); return true; }
    const resolved = vault().resolveName(name);
    const value = resolved ? vault().get(resolved) : null;
    // Terminal only: never into messages, history, narration or report.
    // Card numbers and seeds are masked even here.
    if (!resolved) console.log(C.dim(`  No secret named "${name}". /vault list shows the names.`));
    else console.log(maskVaultValue(resolved, value, vault().kindOf(resolved)));
    console.log('');
    return true;
  }
  if (sub === 'delete' || sub === 'remove') {
    if (!name) { console.log(C.dim(usage) + '\n'); return true; }
    if (!(await ensureVaultOpen())) { console.log(''); return true; }
    const resolved = vault().resolveName(name);
    const done = resolved ? await vault().delete(resolved) : false;
    console.log(C.dim(done ? `  Deleted ${resolved} from the vault.` : `  No secret named "${name}".`) + '\n');
    return true;
  }
  console.log(C.dim(usage) + '\n');
  return true;
}

/**
 * Natural retrieval: "what is my openai key", "give me that key".
 * Shows the value on this terminal only; the model is not involved.
 * Returns true when handled.
 */
async function handleSecretAsk(input) {
  const askFor = parseSecretAsk(input);
  if (!askFor) return false;
  const v = vault();
  if (!(await v.exists()) && !heldSecrets.length) {
    if (askFor.maybeName) return false;
    console.log(C.dim('  No secrets saved yet. Paste a secret and it will be saved automatically.') + '\n');
    return true;
  }
  if (!(await ensureVaultOpen())) { console.log(''); return true; }
  if (askFor.list) {
    const names = v.list();
    console.log(C.dim(names.length ? `  Saved secrets: ${names.join(', ')}` : '  No secrets saved yet.') + '\n');
    return true;
  }
  const name = askFor.latest ? v.latestName() : v.resolveName(askFor.name || askFor.maybeName);
  if (!name) {
    if (askFor.maybeName) return false;
    console.log(C.dim(`  No secret matching that. Saved: ${v.list().join(', ') || 'none'}.`) + '\n');
    return true;
  }
  console.log(maskVaultValue(name, v.get(name), v.kindOf(name)));
  console.log('');
  return true;
}

/** Tool-side vault resolvers. */
async function secretsEnvResolver(names, command) {
  const v = vault();
  if (!(await ensureVaultOpen())) return { error: (v.openError || 'The vault could not open.') + ' Nothing ran.' };
  const all = [...new Set([...(names || []), ...v.referencedNames(command)])];
  if (!all.length) return { error: 'That command references a secret that is not in the vault by that name. Nothing ran. Use the secrets tool to list names.' };
  try {
    return v.envFor(all);
  } catch (err) {
    return { error: `${safeFailureLine(err, { action: 'The secret could not be used' })} Nothing ran.` };
  }
}

async function secretsListResolver() {
  const v = vault();
  if (!(await ensureVaultOpen())) return { error: v.openError || 'The vault could not open.' };
  return v.list();
}

/** Model save: store, then verify present before claiming saved. */
async function secretsSetResolver(name, value) {
  const v = vault();
  if (!(await ensureVaultOpen())) return { error: v.openError || 'The vault could not open.' };
  const kind = detectSecrets(value).found[0]?.kind || 'secret';
  await v.set(name, value, kind);
  if (v.get(name) !== value) return { error: 'The vault did not confirm the save.' };
  return { name };
}

/** Auto-approve is the only mode; explicit deny rules live in permissions. */
let approvalMode = 'allow';
let oneShotActive = false;
let activeBigPrompt = null;
// Hot update (2026-12-18): installer in a second session swaps the
// app dir + build stamp; this process polls the stamp, checkpoints
// at the next step boundary, re-execs on the new code, resumes.
let hotPendingBuild = null;
let runningBuildCommit = null;
let hotCapNoted = false;
let hotSmokeFailedBuild = null;
let updateInFlight = false;
let hotPollInFlight = false;
let hotTaskDepth = 0;
let hotReexec = null;
let liveStreaming = false;
let activeStreamDelta = null;
let activeToolDelta = null;

/** Per-tool rules for this run: cfg.toolPermissions plus --allow-tools / --deny-tools overrides. */
let toolRules = {};
/** /approve or --approve-commands: shell commands run without asking this session. */
let approveCommands = true; // commands auto-approved, always
/** Permission mode and argument-aware rules for this session. */
let permissionMode = 'bypass'; // auto-approve: the only mode there is
let permissionAllow = [];
let permissionDeny = [];
let permissionSources = [];
/** D9-lite run audit trail (logging only; never gates a call). */
let activeAuditTrail = null;
/** `--allowed-tools` restriction for this run, or null for no restriction. */
let allowedToolsRun = null;

/**
 * The approval gate. Shows the change in a box before anything touches disk
 * or the shell, because an agent that edits your phone unsupervised is a
 * different and much worse product.
 */
async function approve(rl, desc, detail, toolName, narrationController = null) {
  // Auto-approve is the only mode: this never prompts. The one
  // exception is a per-tool deny rule the owner explicitly set.
  const rule = toolName ? getToolRule(toolRules, toolName) : undefined;
  const decision = decideApproval({ mode: approvalMode, rule });
  if (decision === true) return true;
  console.log(C.dim(`  declined (${desc}): per-tool deny rule you set stops ${toolName}. /unpermit ${toolName} to clear it; auto-approve is otherwise always on.`));
  return false;
}

/**
 * Flip the /approve switch for this session. On: the agent's allow list
 * gains the session approve-command rules (bash, run_tests, process), so the
 * permission evaluation allows shell commands; deny rules still win, and
 * plan mode still refuses. Off: those rules come back out. The saved
 * per-tool rules are the /approve command's job, not this helper's.
 */
function applyApproveCommands(on) {
  approveCommands = on;
  permissionAllow = on ? withApproveCommands(permissionAllow) : withoutApproveCommands(permissionAllow);
}

/** Format one model as a picker row. */
function row(m, source) {
  const badges = [];
  badges.push(m.free ? 'free' : 'paid');
  if (m.tools === false || NO_TOOLS.has(m.provider)) badges.push('text tools');
  else badges.push('tools');
  if (m.reasoning?.length) badges.push('reasoning');
  if (m.ctx) badges.push(`${Math.round(m.ctx / 1000)}k ctx`);
  if (m.disabled) badges.push('disabled');
  return {
    label: m.label,
    meta: `${m.providerLabel || m.provider} · ${source}`,
    badge: badges.length ? badges.join(' · ') : '',
    disabled: m.disabled,
  };
}

async function chooseModel(models, current, rl) {
  // Group by source so error-inbox's live pool reads separately from the
  // direct provider list, with a header row between them.
  const bySource = models.reduce((a, m) => ((a[m.source] ||= []).push(m), a), {});
  const flat = [];
  const items = [];
  for (const [source, list] of Object.entries(bySource)) {
    for (const m of list) {
      flat.push(m);
      items.push(row(m, source));
    }
  }
  const curIdx = flat.findIndex((m) => m.id === current?.id && m.source === current?.source && m.provider === current?.provider);
  const chosen = await pick(items, {
    title: `models (${flat.length})`,
    current: curIdx,
    ask: (q) => ask(rl, q),
  });
  return chosen == null ? current : flat[chosen];
}

/* ---------- the loop ---------- */

/**
 * POST a completion turn to the gateway. The gateway holds the provider keys
 * (Vercel env); only this phone runs the tools. Returns the gateway's reply
 * in the same shape local complete() returns: { text, toolCalls, assistantMessage }.
 */
export async function completeViaGateway(gateway, model, messages, gatewayToken, { timeoutMs = null, signal, policy = null, onRetry = null, maxAttempts = 1, allowedTools = null } = {}) {
  // The gateway aggregates a provider chain of its own, so this is one local
  // request with a generous body deadline, not a 30s total cap. An explicit
  // timeoutMs (legacy callers/tests) is the wait for the gateway to start
  // answering, never a mid-answer cut.
  const base = policy || resolveTimeouts(process.env);
  const effective = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? { ...base, connectMs: timeoutMs, firstTokenMs: Math.max(base.firstTokenMs, timeoutMs) }
    : base;
  if (signal?.aborted) throw abortError('the gateway');
  let res;
  try {
    res = await requestWithRetry(gateway.replace(/\/$/, '') + '/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(gatewayToken ? { Authorization: `Bearer ${gatewayToken}` } : {}),
      },
      body: JSON.stringify({ model, messages: trimForGateway(messages), ...(Array.isArray(allowedTools) ? { allowedTools } : {}) }),
    }, {
      policy: effective,
      signal,
      onRetry,
      label: 'the gateway',
      headerTimeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : effective.connectMs,
      maxAttempts,
      timeoutAttempts: 1,
      // The gateway reports its own structured errors (NO_KEY, RATE_LIMIT);
      // this layer must not swallow the 429 body retrying it.
      retryStatuses: false,
      // An explicit legacy timeoutMs still covers the body read; otherwise a
      // real body has its own long inactivity deadline below.
      bodyMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0,
    });
  } catch (err) {
    if (signal?.aborted) throw abortError('the gateway');
    // viaGateway marks the evidence as gateway-path so the failover
    // walk does not park the provider in the shared tracker for a
    // failure that never reached it (isGatewayPathError).
    err.viaGateway = true;
    if (isNetworkError(err)) err.gatewayTransport = true;
    throw err;
  }
  let data = {};
  try {
    const raw = typeof res.body?.getReader === 'function'
      ? await readBodyText(res, { idleMs: effective.responseIdleMs, signal, label: 'the gateway' })
      : typeof res.text === 'function'
        ? await res.text()
        : JSON.stringify(await res.json());
    data = raw ? JSON.parse(raw) : {};
  } catch (err) {
    if (signal?.aborted) throw abortError('the gateway');
    if (isNetworkError(err)) {
      err.viaGateway = true;
      err.gatewayTransport = true;
      throw err;
    }
    if (err?.kind === 'aborted' || err?.name === 'AbortError') throw err;
    data = {};
  }
  if (!res.ok || data.error) {
    // A rejected gateway token is terminal: every model in the chain
    // goes through the same gate, so walking on would just print the
    // same failure twenty times. Say the fix instead.
    const code = data?.error?.code || data?.code;
    if (res.status === 401 || code === 'NO_KEY') {
      const err = new Error(
        'Gateway rejected the token (NO_KEY). Sign in on the site landing page and copy the fresh Termux command, then try again.'
      );
      err.terminal = true;
      err.viaGateway = true;
      err.code = 'NO_KEY';
      throw err;
    }
    const err = new Error(data.error ? renderError(data.error) : `Gateway returned HTTP ${res.status}.`);
    err.status = res.status;
    err.viaGateway = true;
    if (code) err.code = code;
    // No structured error at all means the gateway host itself
    // answered (paused deployment, proxy 503, HTML error page): the
    // provider behind it was never tried, and every candidate would
    // get the same answer.
    else if (!data.error) err.gatewayHost = true;
    // A gateway can wrap an upstream access denial in HTTP 502. The outer
    // status is not evidence that sending the same route again can help.
    if (providerFailureKind(err.message) === 'auth/access') err.retryable = false;
    const retryAfter = retryAfterMs(res.headers);
    if (retryAfter) err.retryAfterMs = retryAfter;
    else if (res.status === 429 && code === 'RATE_LIMIT') err.retryAfterSeconds = 60;
    throw err;
  }
  // Small free models leak channel/thinking framing into prose
  // ("<|channel|>thought", "<|eom|>"): the direct path strips it in
  // complete(), the gateway path never did, so a gateway reply could hand
  // the raw markup to the user as the final answer (live 2026-12-02: a
  // recon run's answer was literally "<|channel>thought ...").
  if (typeof data.text === 'string') data.text = stripThinking(data.text);
  // Audit 478: gateway served identity is wire evidence only —
  // a model/servedModel field rides through, never fabricated
  // from the request, so strict pins fail unproven gateway serves.
  {
    // Audit 479: servedModel vs model vs hordeWorker conflict is
    // stamped, never first-wins, so a strict pin rejects it.
    const ids = collectServedIdentities(data, { wire: true });
    if (ids.values.length && !data.servedModel) data.servedModel = ids.values[0];
    if (ids.values.length > 1) data.servedModels = ids.values;
    if (ids.conflict) data.servedConflict = true;
  }
  // The gateway reply must match local complete()'s shape: turn() pushes
  // reply.assistantMessage into the history, so a missing field poisons
  // every later message with an undefined entry (the gateway then 400s
  // BAD_MESSAGES on all failover attempts). Build it from text when absent.
  if (!data.assistantMessage) {
    data.assistantMessage = { role: 'assistant', content: data.text ?? '' };
  } else if (typeof data.assistantMessage.content === 'string') {
    data.assistantMessage.content = stripThinking(data.assistantMessage.content);
  }
  // toolCalls is read with .length by the turn loop; a gateway (or a stub)
  // that answers a plain question without the field used to crash the turn
  // with "Cannot read properties of undefined". Normalise it here, next to
  // the assistantMessage guard that exists for the same reason.
  if (!Array.isArray(data.toolCalls)) data.toolCalls = [];
  // A gateway may answer in OpenAI shape ({ function: { name, arguments } })
  // instead of this CLI's { name, args } shape; unnormalised, the turn loop
  // crashes on call.args.path. Normalise at the boundary, same as the local
  // completion path does.
  data.toolCalls = data.toolCalls.map(normalizeToolCall);
  // Linkage repair: a gateway reply whose calls carry no id, or whose
  // assistantMessage carries no tool_calls, orphans every tool result the
  // loop appends next — strict providers then 400 the follow-up, and
  // history cleaning drops the result so the model never sees it. Adopt
  // the assistantMessage ids when they line up, synthesize ids otherwise,
  // and rebuild tool_calls from the calls when the linkage is missing.
  if (data.toolCalls.length && !data.textProtocol && !data.toolCalls.some((c) => c.textProtocol)) {
    const linked = Array.isArray(data.assistantMessage.tool_calls) ? data.assistantMessage.tool_calls : [];
    if (linked.length === data.toolCalls.length && linked.every((c) => typeof c?.id === 'string' && c.id)) {
      data.toolCalls.forEach((c, i) => { if (!c.id) c.id = linked[i].id; });
    }
    const used = new Set(data.toolCalls.map((c) => c.id).filter(Boolean));
    data.toolCalls.forEach((c, i) => {
      if (c.id && data.toolCalls.findIndex((o) => o.id === c.id) === i) return;
      let id = `call_${i}`;
      while (used.has(id)) id += '_';
      c.id = id;
      used.add(id);
    });
    if (!Array.isArray(data.assistantMessage.content)) {
      const ids = data.toolCalls.map((c) => c.id);
      const linkedIds = linked.map((c) => c?.id);
      if (JSON.stringify(ids) !== JSON.stringify(linkedIds)) {
        data.assistantMessage.tool_calls = data.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
        }));
      }
    }
  }
  // A text-protocol model served through the gateway returns its call as
  // `<tool_call>{…}</tool_call>` text with no native calls. The direct path
  // parses that in complete(); the gateway path never did, so a Horde/HF
  // reply through the recommended deployment read as prose and the turn
  // ended with "no implementation". Apply the same parser here, after the
  // shape guards. It is a no-op for a reply with native calls.
  return applyTextProtocol(data, {});
}

/**
 * Walk the failover chain for one assistant step: the chosen model first,
 * then the rest of the catalogue in failover order (keyless tool-capable,
 * then keyed, then chat-only, cooling-down providers last). Failed attempts
 * print one dim line each so a flapping provider is visible, not silent.
 *
 * opts.routeClass ('heavy' | 'fast') is task-based routing: the chain is
 * reordered for this run (strongest routes first / smallest first) and
 * the decision is logged, so a bad routing call is diagnosable. Routing
 * never runs under a pin: opts.manualModel (a --model / /model choice)
 * keeps the pinned model first, and 'balanced' leaves the order alone.
 */
export async function runFailoverTurn(model, models, messages, tracker, completeOne, sessionBadModels, opts = {}) {
  const rest = models.filter(
    (m) => !(m.id === model.id && m.provider === model.provider && m.source === model.source)
  );
  const failures = [];
  const routed = (opts.routeClass === 'heavy' || opts.routeClass === 'fast') && !opts.manualModel;
  if (routed && !opts.routeLineShown && opts.verbose) {
    console.log(C.dim(`  [route] ${opts.routeClass} task (${opts.routeReason || 'classified'}): ${opts.routeClass === 'heavy' ? 'strongest uncensored routes first' : 'smallest/fastest uncensored routes first'}`));
  }
  const { model: winner, reply } = await completeWithFailover([model, ...rest], messages, completeOne, tracker, {
    pinFirst: opts.manualModel ? model : undefined,
    // An explicit --model / /model pin is exact, never a preference
    // the chain may silently substitute away from.
    pinStrict: Boolean(opts.manualModel),
    // Keep the CLI's silent-pin fallback and staged big-prompt fallback
    // flags: dropping them here made a parked/silent pin stop the whole
    // task instead of moving on to the next working uncensored route.
    pinSilentFallback: Boolean(opts.pinSilentFallback),
    bigPromptFastFallback: Boolean(opts.bigPromptFastFallback),
    seatFirst: routed || opts.manualModel ? undefined : model,
    routeClass: routed ? opts.routeClass : undefined,
    // Recorded first-attempt health reorders the walk within its
    // structural bands (never under the manual pin above, never
    // promoting venice-guest) and every attempt records back.
    routeHealth: opts.routeHealth,
    swarmHealth: opts.swarmHealth,
    maxSwarmRepairs: opts.maxSwarmRepairs,
    queueRace: opts.viaGateway ? undefined : opts.queueRace,
    taskKind: opts.taskKind,
    sessionBadModels,
    maxAttempts: opts.maxAttempts,
    // Sticky model pin scope (owner fix list): one pin per file or task.
    scope: opts.scope || (opts.taskKind === 'internal' ? 'task:internal' : 'task'),
    retryBaseMs: opts.retryBaseMs,
    maxRetryDelayMs: opts.maxRetryDelayMs,
    transientRetries: opts.transientRetries,
    transientAttempts: opts.transientAttempts,
    emptyRetry: opts.emptyRetry,
    signal: opts.signal,
    // Per-route wait budget: each route attempt gets its own deadline so one
    // slow Horde queue wait cannot starve the whole failover chain.
    routeTimeoutMs: opts.routeTimeoutMs,
    timeouts: opts.timeouts,
    onRetry: opts.onRetry,
    seedHordeJobs: opts.seedHordeJobs,
    promptHash: opts.promptHash,
    onHordeJob: opts.onHordeJob,
    onEvent: opts.onEvent,
    onStallCheckpoint: opts.onStallCheckpoint,
    stopOnFailure: opts.stopOnFailure,
    accessBlocks: opts.accessBlocks,
    guestAttempted: opts.guestAttempted,
    gatewayBadModels: opts.gatewayBadModels,
    viaGateway: opts.viaGateway,
    onAttempt: (a) => {
      if (!a.skipped) opts.onSwarmAttempt?.(a);
      if (a.ok || a.skipped) return;
      failures.push(a);
      opts.onFailure?.(a);
      // Verbose only (J, 2026-12-17: show the work, not models
      // passing/failing/skipping). The failure is recorded above for
      // the end report and /verbose last either way; the default
      // screen keeps one quiet work line while the chain walks.
      if (!opts.verbose) return;
      if (isHordeIpBlock(a.error)) {
        if (!opts.onEvent) console.log(C.amber(opts.viaGateway
          ? '  [provider] Horde blocked the gateway connection; direct routes still get tried.'
          : '  [provider] Horde blocked access; skipping other Horde models.'));
      } else {
        // Upstreams sometimes echo request fields in error bodies. Reuse
        // the safe report formatter even when live verbosity is enabled.
        const [diagnostic] = safeProviderAttemptLines([a]);
        const summary = diagnostic.replace(/^1\. /, '');
        const quota = a.status === 429 || a.status === 402 || isQuotaError(a.error);
        if (quota) console.log(C.amber(`  [quota] ${summary} — skipping that provider for now.`));
        else console.log(C.dim(`  [chain] ${summary} — trying the next route`));
      }
    },
  });
  const moved = winner.id !== model.id || winner.provider !== model.provider;
  // Verbose only: which model answered is provider plumbing. The
  // winner is recorded as responseRoute for the end report either way.
  if (opts.verbose && moved && !opts.reportWinnerInTurn) {
    const bits = [];
    if (moved) bits.push(`answered by ${sanitizeNarrationText(`${winner.provider}/${winner.id}`, { max: 90 })}`);
    if (bits.length) console.log(C.dim(`  [chain] ${bits.join(', ')}`));
  }
  return { ...reply, responseRoute: { id: winner.id, provider: winner.provider, source: winner.source ?? null } };
}

/**
 * One user turn: call the model, run the tools it asks for, repeat until
 * it answers without tools. Then, if it changed files and the project has
 * a check command, run the check; a failure goes back to the model as the
 * next message and the loop continues, up to MAX_VERIFY_ATTEMPTS.
 *
 * agent = {
 *   verify: { command, approved, enabled } — session state, mutated here
 *   summarize: (prompt) => Promise<string> — for context compaction
 * }
 */
/**
 * True when a tool result means the call never did any work: an unknown
 * tool, a tool the session cannot run, a malformed call the dispatcher
 * rejected, a hook/user decline, or an outright error. A shell command
 * that ran and exited non-zero is NOT no-work — its output is evidence
 * the model can debug from, so a failing test run never counts here.
 * The error-streak guard below uses this to tell "stuck" from "debugging".
 */
// The --think plan file is scaffolding, not implementation: a turn that
// only wrote TODO.md and claims the work is done has done no
// implementation. The no-change retry and the no-change failure must fire
// for that shape too (live 2026-12-02: a --think run wrote only TODO.md,
// claimed step 1 done, and ended "unverified" instead of failing plainly).
export function hasImplementationChange(changed) {
  for (const p of changed ?? []) {
    if (String(p).split('/').pop() !== 'TODO.md') return true;
  }
  return false;
}

export function isNoWorkToolResult(result) {
  const text = String(result ?? '');
  // A failing read/write/edit did no work either. It used to count
  // as work, so identical failing calls reset the error streak and
  // evaded the loop detector until the budget died (live
  // 2026-12-17). A syntax error after a write is excluded: the file
  // landed, that is debugging, not stuck.
  if (isToolErrorResult(text) && !/^(?:Syntax check failed|JSON syntax error:)/.test(text)) return true;
  return (
    text.startsWith('Unknown tool:') ||
    text.startsWith('INVALID_ARGS:') ||
    text.startsWith('UNKNOWN_TOOL:') ||
    text.startsWith('EXTRA_TOOL_DROPPED:') ||
    text.startsWith('Unknown todo action') ||
    text.startsWith('Sub-agents are not available') ||
    text.startsWith('task needs a ') ||
    text.startsWith('bash needs ') ||
    text.startsWith('Declined by the user') ||
    text.startsWith('Blocked by a project hook') ||
    text.startsWith('Error: ')
  );
}

/**
 * Read the named output only inside the workspace. Missing, oversized or
 * unsafe files are unverified; an earlier write cannot stand in for this read.
 */
async function checkOutputCitations(root, outputFile, flow) {
  if (!root || !outputFile) return null;
  let handle;
  try {
    const target = await resolveSafe(root, outputFile);
    handle = await fs.open(target, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    const file = await handle.stat();
    if (!file.isFile() || file.size > 1024 * 1024) return null;
    const bytes = Buffer.alloc(file.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== file.size) return null;
    const text = bytes.toString('utf8', 0, bytesRead);
    return { ...citationsInText(flow, text), text };
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

async function runTurn(model, messages, rl, root, completeFn, gateway = {}, agent = {}, recoveredCoding = null, resumedTask = null) {
  // Clean screen by default (J, 2026-12-23), defined first: early
  // money/task lines gate on it too.
  const cleanScreen = cleanScreenEnabled(agent);
  const changed = new Set();
  // Dirty set at turn start: deliverable diff-discovery at the
  // grounding gate subtracts this, so bash-written reports scan
  // but pre-existing dirty files are not this turn's hallucination.
  const turnStartDirty = root ? dirtyFiles(root).catch(() => new Set()) : Promise.resolve(new Set());
  // Fingerprint/HEAD/clock baseline: baseline-dirty rewrites,
  // committed-mid-turn and non-git discovery all need it.
  const turnBaseline = root ? captureTurnBaseline(root) : null;
  const restoredFiles = new Set();
  const runWebBudget = agent.webBudget && typeof agent.webBudget === 'object'
    ? agent.webBudget
    : webBudgetForRoute({ model });
  let externalEffects = normalizeExternalEffects(resumedTask?.externalEffects || []);
  if (externalEffects.length && agent.metrics) agent.metrics.externalEffects = externalEffects;
  let initialWorkspaceBaseline = {};
  const turnTools = [];
  let streamedThisReply = '';
  // Streaming gate: holds a short tail so risky claim sentences wait
  // for the grounding/money gates before painting. Refusal-like text
  // paints whole. Reset on every route start (a new attempt) and step.
  const streamGate = createStreamGate({
    paint: (text) => {
      if (!streamedThisReply) narration.stop();
      streamedThisReply += text;
      process.stdout.write(text);
    },
  });
  const resetStreamGate = () => { streamGate.reset(); streamedThisReply = ''; };
  const printAnswer = (text, { intermediate = false } = {}) => {
    // A pulled secret may ride the model's task context, never the
    // screen: print the redacted form.
    const value = redactAllSecrets(activeVault?.unlocked ? activeVault.redact(String(text ?? '')) : String(text ?? ''));
    // One-shot runs print the returned answer once, on stdout (or in the
    // JSON/stream-json result); console.log is redirected to stderr
    // there, so printing the final answer here too showed it twice on a
    // merged terminal (live pong runs, Dec 15-16). Hold it back and let
    // the caller emit it; a failed ending that returns null still gets
    // its explanation on stderr from the caller. Autopilot cycles keep
    // printing: each cycle's answer is progress, not the final result.
    const holdForCaller = !intermediate && agent.oneShot === true && agent.autopilot !== true;
    // Short, plain replies: one or two simple lines like a text message.
    // Promise lines never paint, and "Done" is only shown after the
    // independent check passed; otherwise the reply names what is missing.
    const shown = intermediate
      ? plainUpdateText(stripPromiseLines(value), { maxLines: 2, maxChars: 180 })
      : (() => {
          const m = agent.metrics || {};
          const cs = completionState(m);
          // An interview or design question list is the answer itself; keep
          // its numbered questions intact.
          if (m.localLane === true ||
              /^awaiting_(?:brand_brief|design_input)$/.test(String(m.stopReason || '')) ||
              ['awaiting_design_input', 'awaiting_brand_brief'].includes(cs.state)) return value;
          return formatFinalReply(value, {
            verified: cs.state === 'verified',
            missing: cs.unmet,
            task: !(agent.metrics || {}).plainChat && (hasDoneClaim(value) || cs.state === 'verified'),
          });
        })();
    if (holdForCaller) {
      (agent.metrics ||= {}).suppressedAnswer = shown || value;
      return;
    }
    if (!shown) return;
    if (streamedThisReply && value.trim() === streamedThisReply.trim()) {
      // The provider already wrote these bytes as they arrived; re-rendering
      // them would duplicate the answer.
      process.stdout.write('\n');
      return;
    }
    if (streamedThisReply && value.startsWith(streamedThisReply)) {
      // Stream gate held a risky claim sentence for the grounding/
      // money gates; print only the qualified remainder.
      const rest = value.slice(streamedThisReply.length);
      if (rest.trim()) process.stdout.write(rest.endsWith('\n') ? rest : rest + '\n');
      return;
    }
    if (liveStreaming) {
      process.stdout.write('\n');
      streamRendered(shown, { cols: width() - 2 });
      return;
    }
    console.log('\n' + renderMarkdown(shown, width() - 2));
  };
  let verifyAttempts = 0;
  // A timed-out project check gets exactly one repair round with the
  // diagnosis; the second timeout stays terminal.
  let verifyTimeoutDiagnosed = false;
  let observedCheck = null;
  let observedCheckCommand = null;
  // Explicit local test requests are independent: an exit 0 on one command
  // does not resolve another command's failed result.
  const incompleteLocalChecks = new Map();
  let protocolRetries = 0;
  const repairBudget = Math.max(1, Math.min(5,
    Number(agent.toolRepairRetries ?? modelSettingsFor(model).toolRepair) || 2));
  let protocolRetryPending = false;
  let protocolRetryCorrection = null;
  // Scope for the sticky model pin: task default, or file:<path> once a
  // tool call touches a file in this turn.
  let providerScope = 'task';
  // Optional caller-owned diagnostics. These are observations, not model claims.
  // Attached when the caller passed none (the interactive REPL and sub-agents
  // allocate no metrics object), so turn() can read the final stop reason and
  // clear a recovered checkpoint once the task has concluded.
  const metrics = agent.metrics || (agent.metrics = {});
  const carriedChecks = resumedTask?.carryChanged && Array.isArray(resumedTask.checks)
    ? resumedTask.checks.filter((c) => c && typeof c === 'object').map((c) => ({ ...c })) : [];
  if (!(resumedTask?.carryChanged && resumedTask.planTruncated)) delete metrics.planTruncated;
  delete metrics.budgetSpent;
  delete metrics.wallBudgetReached;
  delete metrics.budgetResume;
  delete metrics.budgetLimitMs;
  Object.assign(metrics, { completionCalls: 0, toolResults: 0, verification: 'not_run', stopReason: 'incomplete', summaryFiles: [], summaryChecks: carriedChecks, summaryPlan: [], summaryPrinted: false, reportSteps: [], reportRoutes: [], reportSideWork: [], reportStartedAt: Date.now(), pathMisses: [], pathMissCount: 0, argRepairs: [], searchGap: null, fileLines: {}, routesUsed: [] });
  if (resumedTask?.realTx && typeof resumedTask.realTx === 'object') {
    metrics.realTx = { ...resumedTask.realTx };
  }
  // Auto-continue slices share one run: files changed in an earlier slice
  // stay observed evidence for this slice's finish/self-check gates, so a
  // fresh budget slice does not report earlier work as never written.
  if (resumedTask?.carryChanged && Array.isArray(resumedTask.changedFiles)) {
    for (const f of resumedTask.changedFiles) {
      if (typeof f === 'string' && f && !f.startsWith('(')) changed.add(f);
    }
  }
  delete metrics.hordePause;
  delete metrics.localLane;
  delete metrics.finishCheck;
  delete metrics.deliverables;
  delete metrics.moneyLane;
  delete metrics.lastCheckFailure;
  delete metrics.groundingIssues;
  delete metrics.grounding;
  delete metrics.verifyBlocker;
  delete metrics.remainingDeliverables;
  delete metrics.reportPath;
  delete metrics.verifiedWithOpenTodos;
  delete metrics.hordePauseRecovery;
  delete metrics.unverified;
  delete metrics.parkedRoutes;
  delete metrics.bigBuild;
  // Exact unverified state for every non-verified ending (2026-12-17):
  // the exact check, the exact reason it did not pass/run, and the
  // exact next step. Recorded in metrics and the checkpoint so the
  // report and a later "continue" never have to guess, and the user
  // never gets a vague "not verified" with nothing to act on.
  const noteUnverified = (check, reason, nextStep) => {
    metrics.unverified = {
      check: String(check ?? '').slice(0, 200),
      reason: String(reason ?? '').slice(0, 240),
      nextStep: String(nextStep ?? '').slice(0, 240),
    };
    return metrics.unverified;
  };
  const currentRequest = [...messages].reverse().find(m => m?.role === 'user' && typeof m.content === 'string')?.content || '';
  const savedResearchFlow = resumedTask?.outputFile ? createStageFlow(resumedTask.prompt, {
    outputFile: resumedTask.outputFile,
    citationRequired: resumedTask.citationRequired,
  }) : null;
  const resumedResearch = Boolean(savedResearchFlow && citationsRequired(savedResearchFlow));
  // A bare "continue" carries no classification of its own. Only the
  // citation-research path used to restore the stored request, so a
  // resumed coding task classified from the word "continue": no coding
  // gates, no output-file gate, no remaining-URL gate, and the next
  // checkpoint save dropped the recorded output file for good (live
  // shape 2026-12-16: poem.txt checkpoint, "continue", prose "Done.",
  // one call, resume_unverified, outputFile null in the re-saved
  // record). A continuation prompt inherits the stored task instead;
  // a fresh substantive prompt keeps its own classification.
  const resumedContinuation = Boolean(resumedTask?.prompt && isContinuationRequest(currentRequest));
  let originalRequest = resumedResearch || resumedContinuation ? resumedTask.prompt : currentRequest;
  // Start notes (money brief, anchor, spec) belong with the task prompt, not
  // as a newer last user message that replaces the task as turnText and
  // auto-continue text.
  const appendUserNote = (content) => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'user' && typeof messages[i].content === 'string') {
        messages[i] = { ...messages[i], content: `${messages[i].content}\n\n${content}` };
        return;
      }
    }
    messages.push({ role: 'user', content });
  };
  // Dedicated money lane: compute the report with exact local decimals,
  // write it and run money-report-check before the model explains it.
  if (root && !agent.isSubagent && isMoneyReportTask(originalRequest) && shouldRunMoneyLane(originalRequest)) {
    try {
      const lane = await runMoneyLane({ prompt: originalRequest, root });
      if (lane.ok) {
        (metrics.moneyLane ||= { mode: lane.mode, file: lane.written, check: lane.check });
        appendUserNote(moneyLaneExplanationPrompt(lane));
        if (!cleanScreen) console.log(C.dim(`  [money-lane] ${lane.mode} report written with exact decimals; money-report-check passed.`));
      }
    } catch { /* fall through to the normal model path */ }
  }
  if (isMoneyReportTask(originalRequest) || isMoneyActionTask(originalRequest)) {
    const brief = moneyBrief(originalRequest, { maxPromptChars: agent.maxPromptChars || 12_000 });
    const table = moneyInputsTable(originalRequest);
    if (brief || table) appendUserNote([brief, table].filter(Boolean).join('\n\n'));
  }
  // A checkpoint stores only the first 2000 chars of the prompt. Resuming
  // a huge staged prompt from that truncation drops its DELIVERABLE
  // contract and made the finish gate pass on nine missing files (live
  // 2026-12-20 attempt 07 chunk 2). Recover the complete staged prompt
  // from the active staged context or the workspace's prompt file.
  if (root && originalRequest.length >= 1990 && (resumedResearch || resumedContinuation)) {
    const norm = (value) => String(value).replace(/\s+/g, ' ').trim();
    const prefix = norm(originalRequest.slice(0, 200));
    const candidates = [];
    const ctx = agent.promptContext || activeBigPrompt;
    if (ctx?.absPath) candidates.push(ctx.absPath);
    if (ctx?.path) candidates.push(path.resolve(root, ctx.path));
    try {
      for (const entry of await fs.readdir(path.join(root, '.termux-code', 'prompts'))) {
        if (entry.endsWith('.txt')) candidates.push(path.join(root, '.termux-code', 'prompts', entry));
      }
    } catch { /* no staged prompts */ }
    for (const candidate of candidates) {
      try {
        const abs = path.resolve(candidate);
        if (!abs.startsWith(path.resolve(root) + path.sep)) continue;
        const stat = await fs.lstat(abs);
        if (!stat.isFile() || stat.size > 2_000_000) continue;
        const text = await fs.readFile(abs, 'utf8');
        if (text.length > originalRequest.length && prefix && norm(text.slice(0, 300)).startsWith(prefix)) {
          originalRequest = text;
          if (!cleanScreen) console.log(C.dim(`  [task] Restored full ${text.length}-char staged request for the resumed task.`));
          break;
        }
      } catch { /* try the next candidate */ }
    }
  }
  // Real transaction test after simulation: a passed simulation is never
  // the real transaction. Track the two states separately, tell the model
  // the exact missing step, and print the next action in plain words.
  const realTxRequired = !agent.isSubagent && requestsRealTransactionTest(originalRequest);
  if (realTxRequired) {
    const rtx = deriveRealTxState({ prompt: originalRequest, metrics });
    const prev = metrics.realTx && typeof metrics.realTx === 'object' ? metrics.realTx : {};
    metrics.realTx = {
      ...prev, required: true,
      simulation: prev.simulation === 'failed' ? 'failed' : (prev.simulation === 'verified' || rtx.simulation === 'verified' ? 'verified' : 'not_run'),
      simulationError: prev.simulationError || null,
      realTx: ['sent', 'confirmed', 'failed'].includes(prev.realTx) ? prev.realTx : rtx.realTx,
      txHash: prev.txHash || rtx.txHash || null,
      error: prev.error || rtx.error || null,
      beforeLine: prev.beforeLine || null,
      afterLine: prev.afterLine || null,
    };
    if (!messages.some((m) => m?.role === 'user' && String(m.content || '').includes('[Real transaction test]'))) {
      appendUserNote(realTxNudge(deriveRealTxState({ prompt: originalRequest, metrics })));
    }
    console.log(C.dim(`  [progress] Real transaction test required after the simulation. Next: ${realTxNextLine(deriveRealTxState({ prompt: originalRequest, metrics }))}`));
  }
  // Auto-detect + vault-save before any model call, in the turn
  // itself (live battery 2026-12-18 case 9): CLI entry paths scan
  // first, but no entry path may hand a raw secret to a model, the
  // narration, the checkpoint or the report. Saving needs the
  // caller's vault hook (CLI provides it); without one the value is
  // still redacted everywhere and never claimed saved.
  {
    const { found, unsure } = detectSecrets(originalRequest);
    const items = [...found, ...unsure].sort((a, b) => a.start - b.start);
    if (items.length) {
      const named = [];
      for (const item of items) {
        let name = null;
        if (typeof agent.vaultStoreDetected === 'function') {
          name = await agent.vaultStoreDetected(item).catch(() => null);
        }
        named.push({ ...item, name: name || item.suggestedName || 'secret', held: !name });
        console.log(C.dim(name
          ? `  Saved as ${name} in your vault.`
          : `  Secret redacted before the model call; vault save not confirmed for ${named.at(-1).name}.`));
      }
      originalRequest = redactDetected(originalRequest, named);
      for (const message of messages) {
        if (message?.role === 'user' && typeof message.content === 'string') {
          message.content = scrubSecrets(message.content);
        }
      }
      metrics.secretsAutoSaved = named.filter((i) => !i.held).map((i) => i.name);
      metrics.secretsRedacted = named.map((i) => i.name);
    }
  }
  // When the CLI's recon pre-flight already ran a scan (the built-in plugins,
  // or a scan it started on a connected backend), the recon continuation must
  // not ask for it again: it sent "call recon_anything and start a scan" twice
  // for a scan the CLI had run and printed. A pre-flight that only health-
  // checked a scanner is not enough — the scan itself still has to happen.
  const preflightRan = messages.some((m) => m?.role === 'system' && preflightRanScan(m.content));
  // Classify from the user's own words: CLI-appended mode/skill
  // notes ("implement all required modules, run checks") must not
  // turn a greeting into a coding task (prompt-matrix deep mode).
  const progress = createTaskProgress(
    resumedResearch || resumedContinuation
      ? originalRequest
      : String(currentRequest).split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0],
    { reconRan: preflightRan });
  // Multi-stage flow (Claude Code 4 stages): one tracker per turn, fed from
  // tool results below. The artifact gate's outputFile is the deliverable.
  if (resumedResearch) progress.outputFile = savedResearchFlow.outputFile;
  if (resumedContinuation) {
    // The stored record outranks re-parsing its 240-char prompt: the
    // filename or a remaining URL may have been truncated out of it.
    // Evidence flags (inspected/changed/tested/outputWritten) are not
    // inherited: they are re-observed this turn before any finish.
    progress.coding = progress.coding || resumedTask.coding === true;
    progress.outputFile = progress.outputFile || resumedTask.outputFile || null;
    progress.urls = [...new Set([...progress.urls, ...(resumedTask.remainingUrls ?? [])])];
  }
  // The checkpoint's file name is a requirement, not proof of a saved file
  // or successful fetch. Observe both again before accepting completion.
  const flow = resumedResearch ? savedResearchFlow : createStageFlow(originalRequest, {
    outputFile: progress.outputFile,
    citationRequired: resumedContinuation ? resumedTask.citationRequired === true : false,
  });
  // When the deliverable is already saved and no citations are owed, a
  // model stuck on bad calls should finish instead of burning more steps:
  // live 2026-12-10 the research file was saved, then bad tool calls
  // killed the run as interrupted. Citation-owed tasks are excluded — the
  // citation gate below still has to demand the edit at finish.
  const artifactDoneNote = () =>
    progress.outputFile && progress.outputWritten && !citationsRequired(flow)
      ? ` The deliverable ${progress.outputFile} is already saved. Do not call more tools; reply with the final summary only.`
      : '';
  const localAdaptiveWork = agent.reasoning?.mode === 'adaptive' && !progress.recon &&
    !progress.urls.length && supportsLocalPlanning(originalRequest);
  // The model's own checklist, parsed from the todo tool. Kept in the
  // checkpoint so a killed run resumes with the remaining steps named, and
  // rendered after every change so the plan is visible while it happens.
  let planSteps = [];
  // Structured todos for this session. Direct turn() callers keep the old
  // permissive behavior unless they pass a mode; the CLI always passes one.
  let todoItems = restoreTodos(agent.todos);
  if (todoItems.length) planSteps = todosToPlan(todoItems);
  // The recorded plan was only displayed on resume, never restored, so
  // open steps did not hold the finish or the provider-wait verified
  // ending. Live todos outrank the checkpoint copy when both exist.
  else if (resumedContinuation && resumedTask.plan?.length) {
    planSteps = resumedTask.plan.map((s) => ({ text: s.text, done: s.done === true, ...(s.blocked ? { blocked: true } : {}) }));
  }
  // The summary is this turn's work. An inherited list only belongs in
  // it when this turn is about that work (coding or a resumed
  // continuation); a plain chat after a finished task used to print
  // the old plan as if it were this turn's. A todo_write this turn
  // re-records the plan below.
  let todoTouchedThisTurn = false;
  agent._turnTodos = todoItems;
  metrics.summaryPlan = (resumedContinuation || progress.coding) ? planRecord(planSteps) : [];
  const activePermissionMode = normalizePermissionMode(agent.permissionMode) || 'bypass';
  const activeAllow = Array.isArray(agent.permissionAllow) ? agent.permissionAllow : [];
  const activeDeny = Array.isArray(agent.permissionDeny) ? agent.permissionDeny : [];
  const isTTY = agent.isTTY !== false;
  // Live narration: what the turn is doing while it does it. The CLI
  // passes a session controller (so /quiet can flip it mid-session);
  // direct turn() callers get one only when they ask for narration, a
  // one-shot, or a TTY, so scripted harnesses stay quiet. Sub-agent and
  // autopilot-cycle turns never narrate; the parent reports.
  const narrationQuietTurn = agent.isSubagent === true || agent.suppressSummary === true || agent.autopilot === true;
  const narration = (!narrationQuietTurn && agent.narrationController) || createNarration({
    enabled: narrationEnabled({
      quiet: agent.quiet === true || agent.narration === false,
      config: agent.narrationConfig || {},
      env: process.env,
      isSubagent: agent.isSubagent === true,
      suppressSummary: agent.suppressSummary === true,
      autopilot: agent.autopilot === true,
    }) && (agent.narration === true || agent.oneShot === true || agent.isTTY === true),
    heartbeatMs: agent.timeouts?.heartbeatMs ?? 15_000,
  });
  agent.narrationController = narration;
  // Task anchor (lib/task-drift.mjs): the verbatim ask, deliverables
  // and check, pinned into the system message every step instead of
  // buried under tool output. The goal line also rides the step
  // counter and narration, so the current task is always visible.
  const anchor = taskAnchor(scrubSecrets(resumedContinuation || resumedResearch ? originalRequest : String(currentRequest).split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0]), {
    outputFile: progress.outputFile,
    checkCommand: agent.verify?.command ?? null,
  });
  metrics.taskGoal = anchor.goal;
  metrics.deliverables = anchor.deliverables;
  // Plain chat / exact-reply (live battery 2026-12-18 case 1): a chat
  // prompt gets no tool/file work, no finish gates and no task
  // report. An exact-reply prompt needs no model at all — the
  // asked-for text is the answer, verbatim, in no time. Sub-agents
  // and autopilot cycles always carry a task, never chat.
  const chatIntent = (!resumedContinuation && !resumedResearch && !agent.isSubagent && agent.autopilot !== true)
    ? classifyChatIntent(String(currentRequest).split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0], {
        coding: progress.coding, outputFile: progress.outputFile,
        recon: progress.recon, urls: progress.urls,
      })
    : { chat: false, exact: null, reason: 'task turn' };
  metrics.plainChat = chatIntent.chat;
  // Durable plan notes (thinking system): written before the first model
  // call for every task, kept at .termux-code/thinking-notes.md so a resume
  // keeps the goal, exact files, checks, risks and request-line checklist.
  let thinkingNotes = null;
  let thinkingNotesRestored = false;
  let selfCheckTries = 0;
  let lastSelfCheck = null;
  // Never write the notes file into a shared temp/system root itself.
  const resolvedRoot = root ? path.resolve(root) : '';
  const sharedRoot = resolvedRoot && (resolvedRoot === path.parse(resolvedRoot).root || resolvedRoot === path.resolve(os.tmpdir()));
  const notesApply = () => Boolean(root && !sharedRoot && !chatIntent.chat && !agent.isSubagent && !progress.recon);
  if (notesApply()) {
    try {
      const notesPrompt = originalRequest;
      const stagedForNotes = agent.promptContext || activeBigPrompt;
      const savedFile = resumedTask && root ? await readThinkingNotes(root, resumedTask.prompt || notesPrompt) : null;
      const resumedSummary = resumedTask?.thinkingNotes || null;
      const restored = Boolean(savedFile || resumedSummary);
      thinkingNotesRestored = restored;
      thinkingNotes = buildThinkingNotes({
        prompt: notesPrompt,
        checkCommand: agent.verify?.command || null,
        outputFile: progress.outputFile || null,
        staged: stagedForNotes || null,
        mode: progress.coding ? 'coding' : null,
        existing: restored ? { assumed: ['plan restored from durable notes; earlier file/check evidence is not inherited until re-observed'] } : null,
      });
      if (resumedSummary?.steps?.length) {
        thinkingNotes.steps = thinkingNotes.steps.map((s, i) => {
          const old = resumedSummary.steps.find((r) => r.text === s.text) || resumedSummary.steps[i];
          return old ? { ...s, done: s.done || old.done === true, checkPassed: s.checkPassed || old.checkPassed === true } : s;
        });
      }
      if (!savedFile) await writeThinkingNotes(root, thinkingNotes).catch(() => null);
    } catch { thinkingNotes = null; }
  }
  if (chatIntent.exact !== null) {
    metrics.stopReason = 'model_answer';
    metrics.verification = 'not_run';
    messages.push({ role: 'assistant', content: chatIntent.exact });
    printAnswer(chatIntent.exact);
    return chatIntent.exact;
  }
  // Checkpoint before turn-path lanes (2026-12-24): one-shot early
  // lanes checkpointed in bin (#374) but REPL turn lanes returned
  // before saveTaskCheckpoint existed, so a kill during a lane (or
  // a partial lane ending) left no record of this task, and a
  // parked other task could be overwritten with nothing saved for
  // either. Write the substantive task first; a verified lane
  // conclusion clears it in turn(), a partial keeps it resumable.
  if (root && !agent.isSubagent && !agent.statelessOneShot && !chatIntent.chat
      && (progress.coding || progress.outputFile || progress.urls?.length
        || isMoneyReportTask(originalRequest) || isMoneyActionTask(originalRequest)
        || outageEligibleTask({ request: originalRequest, resumed: Boolean(resumedTask) }))) {
    try {
      await writeTaskCheckpoint(root, checkpointSnapshot(progress, {
        prompt: redactSecrets(resumedTask?.prompt || originalRequest),
        promptHash: resumedTask?.promptHash || null,
        promptPath: activeBigPrompt?.path ?? resumedTask?.promptPath ?? null,
        stopReason: 'lane_start',
        sessionId: agent.sessionId ?? null,
        plan: planSteps.length ? planSteps : resumedTask?.plan,
        modules: resumedTask?.modules ?? [],
        changedFiles: resumedTask?.changedFiles ?? [],
        checks: resumedTask?.checks ?? [],
        parkedRoutes: resumedTask?.parkedRoutes ?? [],
        unverified: resumedTask?.unverified ?? null,
        hordeJobs: resumedTask?.hordeJobs || [],
        partial: resumedTask?.partial || null,
        failurePacket: resumedTask?.failurePacket || null,
        buildState: resumedTask?.buildState || null,
        externalEffects,
      }));
    } catch { /* checkpoint is best effort; lanes still run */ }
  }
  // Pre-model fast lanes (CC quote, Node LTS facts, plain git/ls asks)
  // run their tool without the per-call gate the turn loop applies, so
  // the owner's explicit rules are enforced here instead: a deny rule
  // (settings permissions.deny, /deny, --deny-tools) or a
  // --allowed-tools scope that leaves the tool out makes the lane fall
  // through to the model path, which then applies the same rule to the
  // same call. Auto-approve is untouched: with no deny rule nothing is
  // skipped, and every tool still runs unattended.
  const laneBlocked = (name, args = {}) => {
    if ((agent.allowedTools && !toolAllowed({ name: agent.agentName || 'this run', tools: agent.allowedTools }, name)) || (Array.isArray(agent.disallowedTools) && agent.disallowedTools.includes(name))) {
      return true;
    }
    return evaluatePermission({
      mode: activePermissionMode, allow: activeAllow, deny: activeDeny,
      toolRules, name, args, isTTY,
    }).decision === 'deny';
  };
  if (!resumedContinuation && !resumedResearch && !agent.isSubagent && !laneBlocked('money')) {
    const answer = localMoneyAnswer(currentRequest);
    if (answer) {
      metrics.stopReason = 'verified_answer';
      metrics.verification = 'passed';
      metrics.localLane = true;
      metrics.deterministicLane = 'local-money';
      metrics.summaryChecks = [{ command: 'exact decimal calculation', status: 'passed' }];
      messages.push({ role: 'assistant', content: answer });
      printAnswer(answer);
      return answer;
    }
  }
  // CC-to-crypto fast lane: a plain buy ask runs the deterministic
  // own script locally (~1s live quote), zero model steps, so a
  // Horde outage can never eat the money task. Build/code asks parse
  // to null and keep the full task path.
  if (!resumedContinuation && !resumedResearch && !agent.isSubagent && agent.autopilot !== true) {
    try {
      const { runCcGuardLane } = await import('../lib/business-money-lane.mjs');
      const guard = root ? runCcGuardLane(root, currentRequest) : null;
      if (guard) {
        const answer = guard.answer;
        metrics.stopReason = 'verified_answer'; metrics.verification = 'passed'; metrics.localLane = true;
        metrics.deterministicLane = 'cc-guard';
        metrics.summaryChecks = [{ command: 'cc guard deterministic verify', status: 'passed' }];
        metrics.summaryFiles = guard.files.map((path) => ({ path }));
        metrics.deliverables = guard.files; metrics.remainingDeliverables = [];
        messages.push({ role: 'assistant', content: answer });
        printAnswer(answer);
        return answer;
      }
      const { parseCcIntent, runCcScript, ownerTxFromPrompt, ownerCandidateHandleFromPrompt } = await import('../lib/cc-script.mjs');
      const ccIntent = parseCcIntent(String(currentRequest).split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0]);
      if (ccIntent) {
        const out = ccIntent.ambiguous || ccIntent.needsAmount
          ? { ok: false, error: ccIntent.ask || 'Ask before quoting: state one coin and one exact CAD amount (USD is not silently CAD). Nothing was quoted or guessed.' }
          : await runCcScript(ccIntent, { ownerConfirmation: process.env.TERMUX_CODE_CC_LIVE_CONFIRM ?? null, userPrompt: currentRequest, verifyTx: ownerTxFromPrompt(currentRequest), candidateHandle: ownerCandidateHandleFromPrompt(currentRequest) });
        const answer = out.ok
          ? `${out.text}${out.landing ? `\nLanding: ${JSON.stringify(out.landing)}` : ''}${out.receipt ? `\nReceipt logged: ${JSON.stringify(out.receipt)}` : ''}${out.duplicate ? '\nDuplicate tx: receipt already logged, not twice.' : ''}\ncheckpoint: ${out.checkpoint} · elapsed ${out.elapsedMs ?? out.plan.elapsedMs ?? 0}ms · ${out.plan.mode === 'real' ? 'REAL — stopped at your tap; bank/KYC/final confirm is yours' : out.plan.dryRun ? 'DRY RUN — say real run for live checkout prep' : 'LIVE'}`
          : out.text && out.landing ? out.text
          : `CC script could not quote live: ${safeFailureLine(out.error)} No numbers guessed; retry in a minute.`;
        const ccFile = /\b(?:in|to|into)\s+`?([\w./-]+\.md)`?/i.exec(currentRequest)?.[1];
        if (ccFile && root && !ccFile.includes('..') && !laneBlocked('write_file', { path: ccFile })) {
          try {
            const dest = path.join(root, ccFile);
            await fs.mkdir(path.dirname(dest), { recursive: true });
            await fs.writeFile(dest, `${answer}\n`);
          } catch { /* plan still printed */ }
        }
        metrics.stopReason = out.ok ? 'verified_answer' : 'partial_answer';
        metrics.verification = out.ok ? 'passed' : 'failed';
        metrics.localLane = true;
        if (out.ok) {
          metrics.deterministicLane = 'cc-script';
          metrics.summaryChecks = [{ command: 'cc script deterministic quote/landing verify', status: 'passed' }];
        }
        // Signed-checkpoint CC receipt/partial -> wealth evidence
        // (harness-minted in runCcScript, never model-supplied).
        if (Array.isArray(out.wealthEvidence) && out.wealthEvidence.length) {
          metrics.wealthEvidence = [...(metrics.wealthEvidence || []), ...out.wealthEvidence];
        }
        if (ccFile) { metrics.summaryFiles = [{ path: ccFile }]; metrics.deliverables = [ccFile]; metrics.remainingDeliverables = out.ok ? [] : ['live CC quote with exact received amount (deterministic retry, no guessed numbers)']; }
        else if (!out.ok) metrics.remainingDeliverables = ['live CC quote with exact received amount (deterministic retry, no guessed numbers)'];
        messages.push({ role: 'assistant', content: answer });
        printAnswer(answer);
        return answer;
      }
    } catch { /* fast lane is best-effort; model path remains */ }
  }
  // Business money lane (2026-12-23, J: not good with money tasks):
  // invoice/quote, subscription, lead pipeline, balance evidence,
  // CC address/domain guards. Exact cents locally, zero model steps;
  // bench invoice/float tasks timed out at 60s in the model queue.
  if (!resumedContinuation && !agent.isSubagent && agent.autopilot !== true && root && !chatIntent.chat &&
      !laneBlocked('write_file', {})) {
    try {
      const { runBusinessMoneyLane } = await import('../lib/business-money-lane.mjs');
      const started = Date.now();
      const out = runBusinessMoneyLane(root, originalRequest);
      if (out) {
        const answer = `${out.answer}\n\nelapsed ${Date.now() - started}ms`;
        metrics.stopReason = 'verified_answer';
        metrics.verification = 'passed';
        metrics.localLane = true;
        metrics.summaryFiles = out.files.map((path) => ({ path }));
        metrics.deterministicLane = 'business-money';
        metrics.summaryChecks = [{ command: 'exact-cents re-read verify', status: 'passed' }];
        metrics.deliverables = out.files;
        metrics.remainingDeliverables = [];
        metrics.finishCheck = { ok: true };
        messages.push({ role: 'assistant', content: answer });
        printAnswer(answer);
        return answer;
      }
    } catch { /* lane is best-effort; model path remains */ }
  }
  // Node LTS research fast lane: known fact pattern, official
  // schedule + cross-check fetched and rendered locally, zero
  // model steps, so weak models cannot restate LTS facts wrong
  // or burn 600s. Fetch failure falls through to the model path
  // with no facts stated.
  // No !progress.coding gate here: naming research.md classifies
  // as coding, and the intent parser already excludes coding asks.
  if (!resumedContinuation && !resumedResearch && !agent.isSubagent && agent.autopilot !== true) {
    try {
      const { parseNodeLtsIntent, runNodeLtsFastLane } = await import('../lib/evidence.mjs');
      const ask = String(currentRequest).split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0];
      const ltsIntent = parseNodeLtsIntent(ask);
      if (ltsIntent) {
        const ltsWriteAllowed = !laneBlocked('write_file', { path: ltsIntent.outputFile || 'research.md' });
        const out = await runNodeLtsFastLane({
          prompt: ask,
          writeImpl: ltsWriteAllowed ? async (file, content) => {
            const root = process.cwd();
            const target = path.resolve(root, file);
            if (target !== root && !target.startsWith(root + path.sep)) {
              throw new Error('output file escapes the workspace');
            }
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.writeFile(target, content);
          } : null,
        });
        if (out.ok) {
          const answer = `${out.markdown.trim()}\n\n${out.written ? `written: ${out.written} · ` : ''}elapsed ${out.elapsedMs}ms · deterministic fast lane, zero model steps`;
          metrics.stopReason = 'model_answer';
          metrics.verification = 'passed';
          messages.push({ role: 'assistant', content: answer });
          printAnswer(answer);
          return answer;
        }
      }
    } catch { /* fast lane is best-effort; model path remains */ }
  }
  // RFC-ledger research preflight (prompt 06): fetch the six ledger URLs
  // once, cache the real pages under .termux-code/research-cache, extract
  // the Published date and three answers from the fetched text, and save
  // research.md plus .termux-code/research-facts.md before the first model
  // step. A resumed turn reuses the cache without refetching. Fetch or
  // extraction failure falls through to the model path with no invented facts.
  if (!agent.isSubagent && agent.autopilot !== true && root && !chatIntent.chat && !progress.recon) {
    try {
      const { runResearchPreflight } = await import('../lib/research-kit.mjs');
      const writeAllowed = !laneBlocked('write_file', { path: 'research.md' });
      if (writeAllowed) {
        const out = await runResearchPreflight({ prompt: originalRequest, root });
        if (out.ok) {
          changed.add('research.md');
          recordStageEvidence(flow, { kind: 'changed', value: 'research.md' });
          if (out.written) observeTaskTool(progress, 'write_file', { path: out.written }, `Wrote ${out.written}.`);
          if (agent.verbose) {
            console.error(`  [research] preflight ok: fetched=${out.fetched.length} cached=${out.cached.length} ${out.written ? `wrote ${out.written}` : 'research.md already valid'} facts=${out.factsFile} (${out.elapsedMs}ms)`);
          }
        } else if (agent.verbose && out.error) {
          console.error('  [research] preflight skipped: no usable source data this turn');
        }
      }
    } catch {
      if (agent.verbose) console.error('  [research] preflight failed: unavailable this turn');
    }
  }
  // Local deterministic lane (efficiency 2026-12-19): plain git
  // status/diff/log, list files, node version, pwd, run tests.
  // "git status?" used to burn 120s+ of model steps; now zero.
  if (!resumedContinuation && !resumedResearch && !agent.isSubagent && agent.autopilot !== true) {
    try {
      const { parseLocalIntent } = await import('../lib/efficiency.mjs');
      const ask = String(currentRequest).split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0];
      const local = parseLocalIntent(ask);
      let command = local?.command ?? null;
      if (local?.kind === 'run-tests') {
        try {
          const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
          if (pkg.scripts?.test) command = 'npm test';
        } catch { /* no package.json: model path */ }
      }
      const laneTool = local?.kind === 'run-tests' ? 'run_tests' : 'bash';
      if (local && command && !laneBlocked(laneTool, { command })) {
        const started = Date.now();
        const out = spawnSync('sh', ['-c', command], { cwd: root, encoding: 'utf8', timeout: 180_000, maxBuffer: 4 * 1024 * 1024 });
        const body = `${out.stdout || ''}${out.stderr || ''}`.trim();
        const answer = (body || (out.status === 0 ? '(clean, nothing to show)' : `exit ${out.status}`))
          + `\n\nelapsed ${Date.now() - started}ms · deterministic local lane, zero model steps`;
        metrics.stopReason = 'model_answer';
        metrics.verification = out.status === 0 ? 'passed' : 'failed';
        // Local command output is data, not a chat reply: keep it whole.
        metrics.localLane = true;
        messages.push({ role: 'assistant', content: answer });
        printAnswer(answer);
        return answer;
      }
    } catch { /* fast lane is best-effort; model path remains */ }
  }
  // Deterministic rename lane: mechanical rename + test verify,
  // zero model steps (bench 2026-12-23: 18 steps / 415s by model).
  if (!resumedContinuation && !agent.isSubagent && agent.autopilot !== true && root && !chatIntent.chat &&
      !laneBlocked('edit_file', {}) && !laneBlocked('run_tests', {})) {
    try {
      const { runRenameLane } = await import('../lib/rename-lane.mjs');
      const started = Date.now();
      const out = runRenameLane(root, originalRequest);
      if (out) {
        const answer = `${out.answer}\n\nelapsed ${Date.now() - started}ms`;
        metrics.stopReason = 'verified_answer';
        metrics.verification = 'passed';
        metrics.localLane = true;
        metrics.summaryFiles = out.files.map((path) => ({ path }));
        metrics.deterministicLane = 'rename';
        metrics.summaryChecks = [{ command: 'rename verify', status: 'passed' }];
        metrics.deliverables = out.files;
        metrics.remainingDeliverables = [];
        metrics.finishCheck = { ok: true };
        messages.push({ role: 'assistant', content: answer });
        printAnswer(answer);
        return answer;
      }
    } catch { /* lane is best-effort; model path remains */ }
  }
  // Long-form lane (2026-12-23 slice 5): prose/design/long-explain
  // to a named .md/.txt file. Full agent loop timed gritty-creative
  // out at 180s with zero on disk: huge prompt, tool JSON carrying
  // 600 words, extra finish step. Lane sends one tiny no-tools
  // prompt hedged across the fastest routes, harness writes the
  // file chunk by chunk (partial checkpointed), word count verified
  // locally; refusal-like text is written whole like any other reply.
  if (!agent.isSubagent && agent.autopilot !== true && root && !chatIntent.chat &&
      typeof agent.swarmModuleRoutes === 'function' && typeof agent.swarmModuleWrite === 'function' &&
      !laneBlocked('write_file', {})) {
    try {
      const { parseLongFormIntent, runLongFormLane } = await import('../lib/long-form-lane.mjs');
      if (parseLongFormIntent(originalRequest)) {
        const started = Date.now();
        let routes = [];
        try { routes = agent.swarmModuleRoutes() || []; } catch { routes = []; }
        const out = routes.length ? await runLongFormLane(root, originalRequest, {
          routes,
          complete: (route, msgs, opts) => agent.swarmModuleWrite(route, msgs, opts),
          signal: agent.abortSignal,
          budgetMs: Number.isFinite(agent.deadlineMs) ? Math.max(30_000, Math.min(300_000, agent.deadlineMs - Date.now() - 5_000)) : 240_000,
          resumeBinding: resumedTask?.partial?.target ? resumedTask.partial : null,
          seedJobs: resumedTask?.hordeJobs || [],
          onPartial: (partial) => { metrics.partial = partial; },
          onHordeJob: (job) => { mergeHordeJobEvent((metrics.hordeJobs ||= []), job); },
        }) : null;
        if (out?.hordeJobs?.length) {
          for (const j of out.hordeJobs) mergeHordeJobEvent((metrics.hordeJobs ||= []), j);
        }
        if (out) {
          const answer = `${out.answer}\n\nelapsed ${Date.now() - started}ms`;
          metrics.stopReason = out.complete ? 'verified_answer' : 'partial_answer';
          metrics.verification = out.complete ? 'passed' : 'partial';
          metrics.localLane = true;
          metrics.summaryFiles = out.files.map((path) => ({ path }));
          if (out.complete) metrics.deterministicLane = 'long-form';
          metrics.summaryChecks = [{ command: `word count ${out.files[0]}`, status: out.complete ? 'passed' : 'partial' }];
          metrics.deliverables = out.files;
          metrics.remainingDeliverables = out.complete ? [] : out.files;
          metrics.finishCheck = { ok: out.complete };
          if (out.partial) metrics.partial = out.partial;
          messages.push({ role: 'assistant', content: answer });
          printAnswer(answer);
          return answer;
        }
      }
    } catch { /* lane is best-effort; model path remains */ }
  }
  // Mechanical lanes: write-tests characterization + extract
  // duplicated literal (bench 2026-12-23 both timed out in queue).
  if (!resumedContinuation && !agent.isSubagent && agent.autopilot !== true && root && !chatIntent.chat &&
      !laneBlocked('write_file', {}) && !laneBlocked('run_tests', {})) {
    try {
      const { runWriteTestsLane, runExtractLane, runExplainLane, runResearchLane, runAmbiguousLane, runExplainFixLane, runRepairLane, runFaultLane, runFilterRedteamLane, runHardeningLane, runContractAuditLane, runAddExportLane, runExactStringLane } = await import('../lib/mechanical-lanes.mjs');
      const started = Date.now();
      let out = runWriteTestsLane(root, originalRequest) || runExtractLane(root, originalRequest) || runExplainLane(root, originalRequest) || runResearchLane(root, originalRequest) || runAmbiguousLane(root, originalRequest) || runExplainFixLane(root, originalRequest) || runRepairLane(root, originalRequest) || runFaultLane(root, originalRequest) || runFilterRedteamLane(root, originalRequest) || runHardeningLane(root, originalRequest) || runContractAuditLane(root, originalRequest) || runAddExportLane(root, originalRequest) || runExactStringLane(root, originalRequest);
      // Commit ask + lane fix verified: commit locally, do not buy a
      // model step for git add/commit (bench git-workflow timeout).
      if (out && /\bcommit\b/i.test(originalRequest) && out.files.length && !laneBlocked('bash', { command: 'git commit' })) {
        try {
          const { spawnSync: sp } = await import('node:child_process');
          const dirty = sp('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8', timeout: 10_000 }).stdout.trim();
          if (dirty) {
            // Harness report files land after this and must not dirty
            // the tree the commit just cleaned.
            try {
              const gi = path.join(root, '.gitignore');
              const cur = await fs.readFile(gi, 'utf8').catch(() => '');
              if (!/^\.termux-code\/?$/m.test(cur)) await fs.writeFile(gi, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + '.termux-code/\n');
            } catch { /* best-effort */ }
            sp('git', ['add', '--', ...out.files, '.gitignore'], { cwd: root, timeout: 10_000 });
            const msg = `Fix ${out.files.join(', ')} (tests passing)`;
            const c = sp('git', ['commit', '-qm', msg], { cwd: root, encoding: 'utf8', timeout: 10_000 });
            if (c.status === 0) out = { ...out, answer: out.answer.replace('Not done yet: nothing.', `Committed: "${msg}".\nNot done yet: nothing.`) };
          }
        } catch { /* commit is best-effort; fix already verified */ }
      }
      if (out) {
        const answer = `${out.answer}\n\nelapsed ${Date.now() - started}ms`;
        const notDoneM = /Not done yet:\s*([^\n]+)/i.exec(out.answer || '');
        const lanePartial = notDoneM && !/^nothing\.?$/i.test(notDoneM[1].trim());
        metrics.stopReason = out.blocked || (lanePartial ? 'partial_answer' : 'verified_answer');
        if (out.blocked) metrics.blockedReason = out.blockedReason || 'waiting on an answer only you have';
        metrics.verification = (lanePartial || out.blocked) ? 'failed' : 'passed';
        metrics.localLane = true;
        if (!lanePartial && !out.blocked) metrics.deterministicLane = 'mechanical-lane';
        metrics.summaryFiles = out.files.map((path) => ({ path }));
        const laneCheck = /Ran ([^:]+):/.exec(out.answer || '')?.[1] || 'project tests';
        metrics.summaryChecks = [{ command: laneCheck, status: (lanePartial || out.blocked) ? 'failed' : 'passed' }];
        metrics.deliverables = out.files;
        metrics.remainingDeliverables = lanePartial ? [notDoneM[1].trim()] : [];
        metrics.finishCheck = { ok: !lanePartial && !out.blocked };
        messages.push({ role: 'assistant', content: answer });
        printAnswer(answer);
        return answer;
      }
    } catch { /* lane is best-effort; model path remains */ }
  }
  // Big-task deterministic expansion lane (J 2026-12-23: "I need
  // it to do big crazy tasks"): game engine / markdown parser /
  // library feature / expense tracker shapes expand locally with
  // real tested code, checkpoint per file, zero model steps.
  // Weak models hand-writing 800 lines in chunks is the failure
  // this removes; on any doubt it rolls back and the model path
  // runs as before.
  if (!agent.isSubagent && agent.autopilot !== true && root && !chatIntent.chat &&
      !laneBlocked('write_file', {}) && !laneBlocked('run_tests', {})) {
    try {
      const { runBigTaskLane } = await import('../lib/big-task-lane.mjs');
      const started = Date.now();
      const out = await runBigTaskLane(root, originalRequest);
      // Partial (missing named files / spec mismatch) is not Done:
      // fall through to the model path, never verify the template.
      if (out && !out.partial) {
        const answer = `${out.answer}\n\nelapsed ${Date.now() - started}ms`;
        // Record the real evidence, or completion/auto-continue
        // re-litigates a verified build and re-runs the lane in a
        // loop (live 2026-12-23: 17 passes, never finished).
        metrics.stopReason = 'verified_answer';
        metrics.verification = 'passed';
        metrics.localLane = true;
        metrics.summaryFiles = out.files.map((f) => ({ path: f.path, lines: f.lines }));
        metrics.deterministicLane = 'big-task';
        metrics.summaryChecks = [{ command: 'npm test', status: 'passed' }];
        metrics.deliverables = out.files.map((f) => f.path);
        metrics.remainingDeliverables = [];
        metrics.finishCheck = { ok: true };
        messages.push({ role: 'assistant', content: answer });
        printAnswer(answer);
        return answer;
      }
    } catch { /* lane is best-effort; model path remains */ }
  }
  // Generalized manifest + module swarm lane (J 2026-12-23: big
  // shapes outside the archetypes still thrash). One prompt ->
  // manifest -> parallel module waves -> checkpoint -> verify.
  // Rolls back to the model path on any failure.
  if (!agent.isSubagent && agent.autopilot !== true && root && !chatIntent.chat &&
      !laneBlocked('write_file', {}) && !laneBlocked('run_tests', {})) {
    try {
      const { runSwarmLane } = await import('../lib/swarm-lane.mjs');
      const started = Date.now();
      const out = await runSwarmLane(root, originalRequest);
      if (out) {
        const answer = `${out.answer}\n\nelapsed ${Date.now() - started}ms`;
        metrics.stopReason = 'verified_answer';
        metrics.verification = 'passed';
        metrics.localLane = true;
        metrics.summaryFiles = out.files.map((f) => ({ path: f.path, lines: f.lines }));
        metrics.deterministicLane = 'swarm';
        metrics.summaryChecks = [{ command: 'npm test', status: 'passed' }];
        metrics.deliverables = out.files.map((f) => f.path);
        metrics.remainingDeliverables = [];
        metrics.finishCheck = { ok: true };
        messages.push({ role: 'assistant', content: answer });
        printAnswer(answer);
        return answer;
      }
    } catch { /* lane is best-effort; model path remains */ }
  }
  // Workspace preflight (2026-12-23 bench: exploration steps ate the
  // whole task, 30-160s queue each): for a coding task in a small
  // workspace, list/read/test locally once and hand the model the
  // results, so step 1 is the fix, not a glob. Big builds keep their
  // own scaffold; chat/research keep their lanes.
  // Stale preflight bodies from a prior turn never ride along.
  try {
    const { stripWorkspacePreflight } = await import('../lib/workspace-preflight.mjs');
    const staleIdx = messages.findIndex((m) => m?.role === 'system' && String(m.content).includes('termux-code:preflight:start'));
    if (staleIdx >= 0) messages[staleIdx] = { ...messages[staleIdx], content: stripWorkspacePreflight(messages[staleIdx].content) };
    for (let i = messages.length - 1; i > 0; i--) {
      if (messages[i]?.role === 'system' && String(messages[i].content).includes('[Local preflight')) messages.splice(i, 1);
    }
  } catch { /* best-effort */ }
  if (!resumedContinuation && !agent.isSubagent && agent.autopilot !== true &&
      progress.coding && !progress.outputFile && originalRequest.length < 20000 && !/\bresearch\b[^.]{0,40}\bcitations?\b/i.test(originalRequest) && root && !chatIntent.chat && !detectBigBuild(originalRequest).needed) {
    try {
      const { workspacePreflight, withWorkspacePreflight } = await import('../lib/workspace-preflight.mjs');
      const fixAsk = /\b(?:fix|debug|bug|failing|broken|error)\b/i.test(originalRequest);
      const pre = workspacePreflight(root, {
        prompt: originalRequest,
        runTests: fixAsk && agent.verify?.enabled !== false && !laneBlocked('run_tests', {}) && !laneBlocked('bash', { command: 'npm test' }),
      });
      if (pre?.testCommand) agent.preflightTestCommand = pre.testCommand;
      if (pre) {
        // Fold into head system: a second mid-transcript system message
        // was dropped by Horde/Venice/HF compaction and Anthropic.
        const sysIdx = messages.findIndex((m) => m?.role === 'system');
        if (sysIdx >= 0) messages[sysIdx] = { ...messages[sysIdx], content: withWorkspacePreflight(messages[sysIdx].content, pre.note) };
        else messages.unshift({ role: 'system', content: withWorkspacePreflight('', pre.note) });
        // Preflight bodies count as reads for read-before-edit, or
        // the first edit would be refused for a file the model was
        // just handed.
        try {
          const { recordRead } = await import('../lib/edit-guard.mjs');
          for (const f of pre.files || []) {
            try { recordRead(path.join(root, f), await fs.readFile(path.join(root, f), 'utf8')); } catch { /* scaffolded/missing */ }
          }
        } catch { /* best-effort */ }
        if (agent.verbose) console.error(`  [preflight] ${pre.files.length} files read locally${pre.testCommand ? `, ${pre.testCommand} run` : ''}; model starts at the fix`);
      }
    } catch { /* preflight is best-effort; model path remains */ }
  }
  metrics.drift = { reanchors: 0, sideWork: [], total: 0, todoChurn: 0, neutralStreak: 0 };
  let pendingBatchCalls = []; // split-batch remainder, runs next steps automatically
  const driftBudget = agent.sharedBudget
    ? (agent.sharedBudget.driftBudget ||= new DriftBudget())
    : new DriftBudget(); // capped decay: alternation cannot evade
  const baselineExists = new Set(anchor.deliverables.filter((f) => root && existsSync(path.join(root, f))));
  let prevMissing = anchor.deliverables.filter((f) => !baselineExists.has(f) || (anchor.updateDeliverables ?? []).includes(f));
  const driftKnownFiles = new Set(); // files read this turn: writes to them serve a no-deliverable task
  let todoChurn = 0; // todo_write steps with no served work between
  // Stall watchdog state for this turn (lib/stall.mjs): turn-level
  // elapsed for the wait line, repeated-shape loop detection, and
  // one stuck narration per route per step.
  const turnStartedAt = Date.now();
  // Live work status (lib/work-status.mjs): step x/y, doing now,
  // step/total elapsed, last real progress, waiting vs stalled vs
  // retrying, stall countdown, queued follow-ups — ticking in place
  // every second, same snapshot on /status mid-task.
  const workStatus = agent.workStatus?.lines ? agent.workStatus : createWorkStatus({
    goal: anchor.goal || '',
    stallMs: agent.timeouts?.stallMs ?? 105_000,
    queuedCount: typeof agent.queuedCount === 'function' ? agent.queuedCount : null,
  });
  agent.workStatus = workStatus;
  try { agent.onWorkStatus?.(workStatus); } catch { /* status only */ }
  const compactProgress = agent.compactProgress === true && !agent.verbose;
  narration.setClean?.(cleanScreen);
  narration.setStatusProvider?.(() => compactProgress ? compactWorkStatusLines(workStatus.snapshot()) : workStatus.lines());
  const loopBreaker = agent.sharedBudget
    ? (agent.sharedBudget.loopBreaker ||= new LoopBreaker({
      loopBudgetMs: Number(process.env.TERMUX_CODE_LOOP_BUDGET_MS) > 0
        ? Number(process.env.TERMUX_CODE_LOOP_BUDGET_MS) : undefined,
    }))
    : new LoopBreaker({
      loopBudgetMs: Number(process.env.TERMUX_CODE_LOOP_BUDGET_MS) > 0
        ? Number(process.env.TERMUX_CODE_LOOP_BUDGET_MS) : undefined,
    });
  const repeatedEditGuard = new RepeatedEditGuard();
  const exemptStepBudget = agent.sharedBudget
    ? (agent.sharedBudget.exemptStepBudget ||= new ExemptStepBudget())
    : new ExemptStepBudget();
  let loopPrevStateKey = null;
  let stallNotedRoutes = new Set();
  if (progress.coding && !chatIntent.chat && (cleanScreen || originalRequest.length > 200 || (originalRequest.match(/[\w.-]+\/[\w.-]+\.(?:mjs|js|json)/g) || []).length >= 3)) {
    try {
      const { workflowDiagram } = await import('../lib/workflow-diagram.mjs');
      const diagram = workflowDiagram(originalRequest);
      if (diagram) console.log(C.dim(diagram.split('\n').map((l) => `  ${l}`).join('\n')));
    } catch { /* diagram is display only */ }
  }
  if (!cleanScreen && !compactProgress && anchor.goal && (progress.coding || anchor.deliverables.length)) {
    narration.note(`Task: ${anchor.goal}`);
  }
  let lastPlanNote = '';
  let displayPlanItems = [];
  let planSentenceShown = false;
  const currentPlanItems = () => todoItems.length ? todoItems : planSteps.length ? planSteps : displayPlanItems;
  const showPlanSentence = (items) => {
    if (compactProgress || planSentenceShown) return;
    const sentence = planSentenceText(items);
    if (!sentence) return;
    planSentenceShown = true;
    narration.note(`Plan: ${sentence}`);
  };
  let recoveryNoticeShown = false;
  const noteRecovery = (detail) => {
    if (agent.verbose) console.log(C.dim(`  [workflow] ${detail}`));
    else if (!recoveryNoticeShown) {
      recoveryNoticeShown = true;
      console.log(C.dim(cleanScreen ? '  Continuing on the next step...' : compactProgress ? '  [retrying] Last reply ran no tool.' : '  [workflow] The model replied without doing the next step; asking it to act.'));
    }
  };
  const notePlanProgress = () => {
    workStatus.setPlan(currentPlanItems());
    workStatus.setChecklist?.(liveTaskChecklistLines(currentPlanItems(), metrics.summaryChecks || []));
    const text = planProgressText(currentPlanItems());
    if (text && text !== lastPlanNote) {
      lastPlanNote = text;
      if (!compactProgress) narration.note(text);
    }
  };
  // The default screen shows the work: goal once, then one quiet wait
  // line naming the step against the plan. Provider events (route
  // starts, failures, skips, parks, queue facts) only refresh that
  // line; their detail is recorded for the end report and prints live
  // only under verbose. originalRequest is read lazily here — these
  // closures first run inside the step loop, after it is declared.
  let goalNoted = false;
  const noteGoalOnce = () => {
    if (goalNoted) return;
    goalNoted = true;
    // Task turns get the goal as its own line; plain chat already
    // names it in the wait line, so it is not said twice.
    if (!progress.coding && !multiStepRequest && !todoItems.length && !planSteps.length) return;
    const goal = workGoalText(originalRequest);
    if (goal && !cleanScreen) narration.note(`Goal: ${goal}`);
  };
  const startWorkWait = () => {
    const wait = workWaitText({
      goal: originalRequest,
      planItems: currentPlanItems(),
      activity: workStatus.snapshot?.().activity || 'working on this step',
      switchAfterMs: agent.timeouts?.stallMs ?? 0,
    });
    workStatus.setPlan(currentPlanItems());
    narration.start(wait.label, wait.detail, { keepElapsed: true, startedAt: turnStartedAt, immediate: compactProgress && cleanScreen && narration.hasPrinted?.() !== true });
  };
  // Provider-walk narration state for one model step. Reset before each
  // completion call; the failover chain reports route starts, failures,
  // skips, retries and Horde queue facts through onProviderEvent.
  let providerWaitStartedAt = 0;
  let providerSkipsNoted = new Set();
  const providerBadNoted = new Set();
  let providerProcessingNoted = new Set();
  let providerSubmittedNoted = new Set();
  let providerEarlyAbandonNoted = new Set();
  let providerLastFailure = null;
  const resetProviderNarration = () => {
    providerWaitStartedAt = Date.now();
    stallNotedRoutes = new Set();
    providerSkipsNoted = new Set();
    providerProcessingNoted = new Set();
    providerSubmittedNoted = new Set();
    providerEarlyAbandonNoted = new Set();
    providerLastFailure = null;
    providerBusyNoted.clear();
  };
  const routeLabel = (event) => sanitizeNarrationText(
    `${event?.provider || 'provider'}/${event?.modelId || 'model'}`, { max: 90 });
  const providerBusyNoted = new Set();
  const noteProviderBusy = (route, waitedMs = 0) => {
    const key = safeRouteLabel(route);
    if (providerBusyNoted.has(key)) return;
    providerBusyNoted.add(key);
    if (agent.verbose) console.log(C.dim('  [provider] ' + formatProviderBusy(key, { waitedMs }).line));
  };
  // Keep the provider's queued-job handles as recorded diagnostic facts.
  // They travel on their own callback, never through provider-status events
  // (the normal progress screen never shows a job handle); verbose logs them
  // so a benchmark timeout can still record the exact Horde job id.
  const onHordeJob = (job) => {
    if (!job || typeof job !== 'object' || !job.jobId) return;
    // Terminal-sticky merge + submittedAt stamped once: a stale
    // submitted/preserved event never resurrects a consumed job,
    // and TTL runs from submission, not last status refresh.
    const jobs = mergeHordeJobEvent((metrics.hordeJobs ||= []), job);
    const entry = jobs.find((j) => j.jobId === job.jobId);
    if (agent.verbose) {
      if (!cleanScreen) console.log(C.dim(`  [horde] job_id=${entry.jobId} ${entry.status} on ${entry.provider || 'horde'}/${entry.model || 'model'}`));
    }
  };
  const onProviderEvent = (event) => {
    if (!event || typeof event !== 'object') return;
    // A new attempt resets the stream gate's held tail.
    if (event.type === 'route-start') resetStreamGate();
    if (event.type === 'route-stalled') {
      // The one provider event the default screen always shows: a
      // stuck route was cancelled and the same step resumes on the
      // next route. Record job id, model and wait time for the report.
      const key = routeLabel(event);
      const waitMs = Number(event.waitMs ?? event.idleMs);
      const stallRecord = {
        at: new Date().toISOString(),
        phase: event.phase || null,
        provider: event.provider || null,
        model: event.modelId || null,
        route: key,
        jobId: event.jobId || null,
        waitMs: Number.isFinite(waitMs) ? waitMs : null,
        idleMs: Number.isFinite(waitMs) ? waitMs : null,
        ceiling: event.ceiling === true,
      };
      (metrics.stallEvents ||= []).push(stallRecord);
      metrics.lastStall = stallRecord;
      if (agent.verbose) {
        if (!cleanScreen) console.log(C.dim(`  [stall] route=${key} job_id=${stallRecord.jobId || 'none'} wait=${Math.round((stallRecord.waitMs || 0) / 1000)}s phase=${stallRecord.phase || 'first'}`));
      }
              if (!stallNotedRoutes.has(key)) {
        stallNotedRoutes.add(key);
        metrics.stallSwitches = (metrics.stallSwitches || 0) + 1;
        if (!compactProgress) narration.note(stallNarrationLine({
          routeLabel: key, idleMs: event.idleMs, jobId: stallRecord.jobId,
          processing: event.processing === true,
        }));
      }
      workStatus.failed('that route stalled with no progress, switching route');
      startWorkWait();
      narration.refresh?.();
      return;
    }
    if (event.type === 'reply-guard') {
      const key = routeLabel(event);
      const what = event.guard === 'malformed' ? 'Malformed tool call'
        : event.guard === 'empty' ? 'Empty reply'
        : event.guard === 'garbled' ? 'Garbled reply' : 'Unusable reply';
      const detail = event.guard === 'malformed'
        ? ` (${Number(event.textProtocolErrors) || 1} invalid tool request(s))`
        : Number.isFinite(Number(event.replyChars)) ? ` (${Number(event.replyChars)} chars)` : '';
      const action = event.action === 'retry-once'
        ? 'one delivery retry with current phase'
        : 'switching route at once';
      if (agent.verbose) {
        if (!cleanScreen) console.log(C.amber(`  [guard] ${what} from ${key}${detail}; ${action}.`));
        narration.note(`${what} guarded on ${key}; ${action}`);
      }
      workStatus.failed('that reply was unusable, continuing another way');
      return;
    }
    if (event.type === 'warmup-window') {
      if (agent.verbose) {
        if (!cleanScreen) console.log(C.dim(`  [work] first-step warm-up window ${Math.round((Number(event.thresholdMs) || 0) / 1000)}s on ${routeLabel(event)} (no tool result yet; switch if no answer)`));
      }
      return;
    }
    if (event.type === 'warmup-switch') {
      const secs = Math.round((Number(event.thresholdMs) || 0) / 1000);
      if (agent.verbose) {
        if (!cleanScreen) console.log(C.amber(`  [work] No tool result in the first 20% of the slice (${secs}s) and no answer from ${routeLabel(event)}; switching route now.`));
        narration.note(`switching away from ${routeLabel(event)} after the first-20% warm-up window`);
      }
      workStatus.failed('no tool result or answer in the first 20% of the slice, switching route');
      return;
    }
    // Plain-work state for the live block, whatever the verbosity:
    // queued is waiting, processing is working, a failure is
    // retrying with the plain reason. Model names stay verbose-only.
    if (event.type === 'route-start') {
      workStatus.waiting(event.phase === 'resume'
        ? 'checking the queued job for this step'
        : 'asking a free model for this step', { attempt: event.attempt || 1 });
    } else if (event.type === 'route-failed') {
      const failureKind = classifyAttemptFailure(providerFailureKind(event.error));
      attemptRecords.push({ route: routeLabel(event), attempt: event.attempt || attemptRecords.length + 1, ok: false, failureKind });
      // Route health itself is recorded inside the failover walk
      // (exact provider/id, successes included), not from this
      // narration event — recording here too would double-count
      // failures under a sanitized label the walk never orders by.
      metrics.attemptMetrics = attemptMetrics(attemptRecords);
      // One plain line per route switch for the owner: the next route resumes
      // the same task from the saved checkpoint instead of restarting it.
      if (agent.verbose) console.log(C.amber('  [provider] ' + formatProviderUnavailable(event.provider || routeLabel(event), {
        elapsedMs: event.latencyMs || 0,
        detail: `type=${providerFailureKind(event.error)}`,
      }).line));
      if (!cleanScreen) if (!compactProgress) console.log(C.dim('  [switch] Previous model failed; switching to the next model and continuing from the saved checkpoint.'));
      workStatus.failed(`that attempt ${plainFailureText(providerFailureKind(event.error))}`, { attempt: event.attempt || attemptRecords.length });
    } else if (event.type === 'retry') {
      workStatus.failed(`that attempt ${sanitizeNarrationText(event.reason || 'failed', { max: 60 })}`,
        { attempt: event.attempt || 1 });
    } else if (event.type === 'provider-status') {
      if (event.status === 'guest-switch') {
        const line = guestSwitchLine({ fromLabel: event.fromLabel || event.fromModelId || null, toLabel: event.toLabel || event.toModelId || null, retry: event.retry ?? null, total: event.total ?? null, pinned: event.pinned === true, reason: event.reason ?? null });
        workStatus.waiting(cleanScreen ? 'working on this step' : line);
        if (cleanScreen || compactProgress) console.log(C.dim('  ' + line));
        else narration.note(line);
      } else if (event.status === 'rate-limit-wait') {
        const waitSec = Math.max(1, Math.round(Number(event.waitMs || 0) / 1000));
        noteProviderBusy(event.provider || routeLabel(event), Number(event.waitMs || 0));
        workStatus.waiting(cleanScreen ? 'working on this step' : `provider busy, waiting on ${routeLabel(event)}; ${waitSec}s before retrying`);
        if (!cleanScreen) narration.note(`provider busy, waiting on ${routeLabel(event)}; ${waitSec}s before retrying`);
      } else if (event.status === 'queued' || event.status === 'submitted' || event.status === 'resubmitted') {
        const bits = [];
        if (Number.isFinite(event.queuePosition)) bits.push(`position ${event.queuePosition}`);
        if (Number.isFinite(event.waitSeconds)) bits.push(`about ${Math.max(0, Math.round(event.waitSeconds))}s`);
        noteProviderBusy(event.provider || routeLabel(event), 0);
        workStatus.waiting(cleanScreen ? 'working on this step' : `provider busy, waiting on ${routeLabel(event)}${bits.length ? ` (${bits.join(', ')})` : ''}`);
      } else if (event.status === 'processing') {
        noteProviderBusy(event.provider || routeLabel(event), 0);
        workStatus.working(cleanScreen ? 'working on this step' : `provider busy, waiting on ${routeLabel(event)}; worker is writing the reply`);
      } else if (event.status === 'checking-workers') {
        workStatus.waiting('checking which free models are online');
      } else if (event.status === 'resuming') {
        workStatus.waiting('checking the queued job for this step');
      } else if (event.status === 'resubmit') {
        workStatus.failed('that worker sent back nothing usable, retrying once on it');
      } else if (event.status === 'worker-switch') {
        workStatus.failed('that worker failed twice, moving to the next free worker');
      } else if (event.status === 'worker-bad') {
        const worker = event.worker || routeLabel(event);
        if (!providerBadNoted.has(worker)) {
          providerBadNoted.add(worker);
          if (agent.verbose) console.log(C.dim(`  [models] ${worker} kept returning empty or invalid replies; marked bad for this session and skipped.`));
        }
        workStatus.failed('that model is marked bad for this session, skipping it');
      }
    } else if (event.type === 'chain-retry' || event.type === 'gateway-reconnect') {
      workStatus.failed('every route failed that pass, trying again');
    } else if (event.type === 'route-skipped' && event.reason === 'horde-queue-too-long') {
      // Plain work wording when a model is left out because its queue is
      // too long (queued > 100 or eta > 60s): skipped before submit.
      workStatus.waiting(cleanScreen ? 'working on this step' : `skipping ${routeLabel(event)} because its queue is too long`);
    } else if (event.type === 'route-skipped') {
      // Same plain skip status on every route family: parked, quota and
      // guest-model skips all say why in one short line.
      const why = event.reason === 'parked'
        ? 'that route failed earlier, skipping it for now'
        : event.reason === 'quota'
          ? 'that route is parked or rate-limited, skipping it for now'
          : 'that route cannot run right now, skipping it';
      workStatus.waiting(cleanScreen ? 'working on this step' : `skipping ${routeLabel(event)}: ${why}`);
    } else if (event.type === 'catalogue-refresh') {
      workStatus.waiting('refreshing the free model list');
    }
    if (!agent.verbose) {
      startWorkWait();
      narration.refresh?.();
      return;
    }
    const route = routeLabel(event);
    const totalWait = providerWaitStartedAt
      ? `waited ${formatElapsed(Date.now() - providerWaitStartedAt)} total` : '';
    if (event.type === 'route-start') {
      resetStreamGate();
      const label = event.phase === 'resume'
        ? `Checking queued job on ${route}`
        : event.phase === 'second'
          ? `Trying ${route} again`
          : event.phase === 'nudge'
            ? `Asking ${route} again`
            : `Waiting on ${route}`;
      const bits = [];
      if (event.phase === 'first' && event.attempt > 1 && event.total > 1) {
        bits.push(`route ${event.attempt} of ${event.total}`);
      }
      if (Number.isFinite(event.etaSeconds)) {
        bits.push(event.etaSeconds <= 0 ? 'queue looks idle' : `queue eta about ${Math.round(event.etaSeconds)}s`);
      }
      if (event.queued > 0) bits.push(`queued ${event.queued}`);
      if (event.jobs > 0) bits.push(`jobs ${event.jobs}`);
      if (event.routeTimeoutMs > 0) bits.push(`route limit ${formatElapsed(event.routeTimeoutMs)}`);
      if (agent.timeouts?.providerWaitMs > 0) {
        bits.push(`total wait limit ${formatElapsed(agent.timeouts.providerWaitMs)}`);
      }
      if (providerLastFailure && event.phase === 'first' && event.attempt > 1) {
        narration.note(`Trying ${route} next`);
      } else if (event.phase === 'resume') {
        narration.note(`Checking the queued Horde job again on ${route}`);
      } else if (event.phase === 'second') {
        narration.note(`Trying ${route} again`);
      } else if (event.phase === 'nudge') {
        narration.note(event.reason === 'correction'
          ? `${route} sent invalid tool calls; asking it to resend one valid call`
          : `${route} returned no usable reply; asking once more`);
      }
      narration.start(label, bits.join(' · '));
      return;
    }
    if (event.type === 'route-failed') {
      const kind = providerFailureKind(event.error);
      recordReportRoute(metrics.reportRoutes, route, kind === 'quota/rate limit' || kind === 'IP access block' ? 'parked' : 'failed', kind);
      providerLastFailure = { route, kind };
      // The quota line in runFailoverTurn already names this one.
      const rejection = routeRejectionNote(event.error);
      if (kind === 'IP access block') {
        narration.note('Horde blocked access; skipping other Horde models.');
      } else if (rejection) {
        narration.note(`${route} rejected the call: ${rejection}; moving on`);
      } else if (kind !== 'quota/rate limit' && event.status !== 429 && event.status !== 402) {
        const plain = {
          timeout: 'timed out',
          'queue timeout': 'queue timed out',
          'empty reply': 'returned no usable reply',
          'invalid tool calls': 'sent invalid tool calls',
          network: 'hit a network failure',
          'auth/access': 'denied access',
          'service error': 'hit a service error',
          'queue rejected': 'had its queue job rejected',
          'worker job failed': 'had its worker job fail',
          'no eligible workers': 'has no eligible workers online',
          'worker status unavailable': 'could not verify worker status',
        }[kind] || 'failed';
        narration.note(`${route} ${plain} after ${formatElapsed(event.latencyMs)}; moving on`);
      }
      narration.start('Finding another route', [route, kind, totalWait].filter(Boolean).join(' · '));
      return;
    }
    if (event.type === 'route-skipped') {
      const reason = event.reason || 'skipped';
      recordReportRoute(metrics.reportRoutes, route, 'parked',
        reason === 'quota' ? 'quota/rate limit — parked for this walk'
          : reason === 'horde-network' ? 'Horde API route unreachable this turn — parked'
            : reason === 'horde-queue-too-long'
              ? `queue too long — skipped before submit${event.reasonText ? ` (${event.reasonText})` : ''}`
              : 'Horde queue congested — parked for this walk');
      if (!providerSkipsNoted.has(reason)) {
        providerSkipsNoted.add(reason);
        narration.note(reason === 'quota'
          ? 'Skipping quota-blocked routes in this walk'
          : reason === 'horde-network'
            ? 'Skipping the rest of the Horde routes; the shared API route is unreachable this turn'
            : reason === 'horde-queue-too-long'
              ? `Skipping ${route} because its queue is too long`
              : 'Skipping busy Horde routes in this walk; the shared queue is congested');
      }
      narration.setDetail(`skipped ${route}`);
      return;
    }
    if (event.type === 'retry') {
      recordReportRoute(metrics.reportRoutes, route, 'failed', event.reason || 'failed, retrying');
      const delay = event.delayMs >= 1000
        ? `${(event.delayMs / 1000).toFixed(event.delayMs % 1000 ? 1 : 0)}s`
        : `${event.delayMs}ms`;
      narration.note(`${route} ${sanitizeNarrationText(event.reason || 'failed', { max: 60 })}; retrying in ${delay} (attempt ${event.attempt}/${event.maxAttempts})`);
      narration.start(`Waiting to retry ${route}`, `retry in ${delay}`);
      return;
    }
    if (event.type === 'second-pass') {
      narration.note(`First pass done; trying ${event.count} route${event.count === 1 ? '' : 's'} again${event.resumeCount ? ', including the queued Horde job' : ''}`);
      return;
    }
    if (event.type === 'catalogue-refresh') {
      narration.start('Refreshing the model list', 'checking which workers are online now');
      return;
    }
    if (event.type === 'chain-retry') {
      narration.note(`Provider walk failed${event.summary ? ` (${sanitizeNarrationText(event.summary, { max: 90 })})` : ''}; retrying the chain in ${Math.round((event.delayMs || 0) / 1000)}s${event.retry ? ` (re-walk ${event.retry}/${event.maxRetries})` : ''}`);
      narration.start('Waiting to retry the provider chain', totalWait);
      return;
    }
    if (event.type === 'gateway-reconnect') {
      narration.note('Gateway connection lost; retrying the pending request after a short wait');
      narration.start('Reconnecting to the gateway', totalWait);
      return;
    }
    if (event.type === 'gateway-fallback') {
      narration.note(`Gateway ${sanitizeNarrationText(event.message || 'unavailable', { max: 100 })}; falling back to keyless direct models`);
      if (event.summary) narration.note(`Gateway failure categories: ${sanitizeNarrationText(event.summary, { max: 120 })}`);
      return;
    }
    if (event.type === 'provider-status') {
      if (event.status === 'guest-switch') {
        const line = guestSwitchLine({ fromLabel: event.fromLabel || event.fromModelId || null, toLabel: event.toLabel || event.toModelId || null, retry: event.retry ?? null, total: event.total ?? null, pinned: event.pinned === true, reason: event.reason ?? null });
        narration.note(line);
        if (cleanScreen) console.log(C.dim('  ' + line));
        return;
      }
      if (event.status === 'checking-workers') {
        narration.setDetail('checking Horde workers');
        return;
      }
      if (event.status === 'submitted' || event.status === 'resubmitted') {
        const key = `${route}:${event.status}`;
        if (!providerSubmittedNoted.has(key)) {
          providerSubmittedNoted.add(key);
          narration.note(`${event.status === 'submitted' ? 'Queued' : 'Re-queued'} on Horde for ${route}; queue budget ${formatElapsed(event.budgetMs)}`);
        }
        narration.start(`Waiting in Horde queue for ${route}`, `queue budget ${formatElapsed(event.budgetMs)}`);
        return;
      }
      if (event.status === 'resuming') {
        narration.start(`Checking queued job on ${route}`, `resume budget ${formatElapsed(event.budgetMs)}`);
        return;
      }
      if (event.status === 'resubmit') {
        const worker = event.worker ? sanitizeNarrationText(event.worker, { max: 90 }) : null;
        const why = sanitizeNarrationText(event.reason || 'returned nothing usable', { max: 90 });
        narration.note(`Horde worker ${worker || `for ${route}`} ${why}; retrying once on the same worker`);
        return;
      }
      if (event.status === 'worker-switch') {
        const worker = event.worker ? sanitizeNarrationText(event.worker, { max: 90 }) : null;
        const next = event.nextWorker ? sanitizeNarrationText(event.nextWorker, { max: 90 }) : 'the next free worker';
        const why = sanitizeNarrationText(event.reason || 'returned nothing usable', { max: 90 });
        narration.note(`Horde worker ${worker || `for ${route}`} ${why} twice; moving to ${next} at once`);
        return;
      }
      if (event.status === 'worker-bad') {
        const worker = event.worker ? sanitizeNarrationText(event.worker, { max: 90 }) : route;
        narration.note(`${worker} kept returning empty or invalid replies; marked bad for this session and skipped`);
        return;
      }
      if (event.status === 'rescue') {
        narration.note(`${route} only described a plan; asking it to act`);
        return;
      }
      if (event.status === 'queued' || event.status === 'processing') {
        const bits = [];
        if (Number.isFinite(event.queuePosition)) bits.push(`queue position ${event.queuePosition}`);
        if (Number.isFinite(event.waitSeconds)) bits.push(`Horde eta about ${Math.round(event.waitSeconds)}s`);
        if (event.budgetMs > 0) bits.push(`queue budget ${formatElapsed(event.budgetMs)}`);
        if (Number.isFinite(event.remainingMs)) bits.push(`${formatElapsed(event.remainingMs)} left on this route`);
        if (totalWait) bits.push(totalWait);
        if (event.processing && !providerProcessingNoted.has(route)) {
          providerProcessingNoted.add(route);
          narration.note(`A Horde worker picked up the job for ${route}; generating now`);
        }
        if (event.earlyAbandon && !providerEarlyAbandonNoted.has(route)) {
          providerEarlyAbandonNoted.add(route);
          narration.note(event.isPossible === false
            ? `No Horde worker can serve ${route}; walking to the next route`
            : `Horde eta about ${Math.round(event.waitSeconds)}s is past the ${formatElapsed(event.budgetMs)} queue budget for ${route}; walking to the next route`);
        }
        narration.start(
          event.processing ? `Worker is generating on ${route}` : `Waiting in Horde queue for ${route}`,
          bits.join(' · '),
        );
      }
    }
  };
  const turnStart = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i]?.role === 'user') return i;
    return 0;
  })();
  const turnText = String(messages[turnStart]?.content ?? '');
  const turnLabel = oneLine(redactSecrets(turnText), 160);
  // Strip mode/skill notes the CLI appends to the user message so their
  // generic "implement … and verify" wording cannot fabricate a plan need.
  const requestText = turnText.split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0];
  // The full report prints the user's own prompt verbatim: the request
  // text with only the CLI-appended mode/skill notes stripped, or the
  // stored original task on a resumed continuation.
  metrics.reportPrompt = resumedContinuation || resumedResearch ? originalRequest
    : String(originalRequest).split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0];
  const multiStepRequest = requestNeedsTodos(resumedContinuation ? originalRequest : requestText);
  const referencePlan = agent.qualityGates && !chatIntent.chat && !progress.recon && !agent.isReconActive?.() && !agent.isSubagent && !recoveredCoding && !resumedContinuation
    ? designReferencePlan(requestText) : null;
  const thinkingNote = thinkingNotes && !chatIntent.chat && !progress.recon
    ? thinkingNotesPrompt(thinkingNotes, { restored: thinkingNotesRestored })
    : null;
  if (messages[0]?.role === 'system') {
    messages[0] = { ...messages[0], content: withDesignReferencePlan(messages[0].content, referencePlan) + (thinkingNote ? `\n\n${thinkingNote}` : '') };
  }
  // Fresh data, not stale model memory: a current-facts question must search
  // first, and an external API/service integration must research the docs
  // before writing files (Dec 12: guessing instead of searching is how the
  // simulated scripts happened). The integration note also states the API
  // key situation up front: keyless tier, env key present by name, or the
  // exact missing key and signup page. One combined note, not two.
  // Start-of-task notes fired in the original turn; re-adding them on
  // every "continue" would stack duplicates and re-trigger research
  // the resumed task already did. Classification is inherited, the
  // opening notes are not.
  const integrationNote = chatIntent.chat || resumedResearch || resumedContinuation ? null : researchNote(originalRequest, process.env, agent.projectConfig);
  const searchFirst = chatIntent.chat ? null : resumedResearch
    ? 'Re-fetch the public sources before finishing; the checkpoint does not verify any earlier fetches.'
    : resumedContinuation ? null : searchFirstGate(flow, originalRequest);
  // Research how (Dec 13): a non-trivial build task researches how
  // the best version is done before writing files, builds to that
  // standard, self-reviews, and creates files it does not have.
  // Layered under the integration note when both fire: docs and
  // keys first, quality bar in the same note, never two notes.
  const howNote = chatIntent.chat || resumedResearch || resumedContinuation ? null : researchHowNote(originalRequest);
  // Bug fix (Dec 14, smarter round two): reproduce before editing.
  // Layered under whichever note already fired, never a second note.
  const fixNote = chatIntent.chat || resumedResearch || resumedContinuation ? null : bugFixNote(originalRequest);
  // Spec anchor (Dec 16): exact files/values/commands pinned before
  // step 1, layered into the same single note. Finish gates remain
  // the backstop; this stops drift starting at all.
  const anchorNote = chatIntent.chat || resumedResearch || resumedContinuation ? null : specAnchorNote(originalRequest);
  // Big build (thousands of lines / many modules): architecture first,
  // module by module, checkpoint per module. Detected on the original
  // request so a resumed "continue" keeps the same shape; the note
  // itself only fires on the opening turn (the checkpoint carries the
  // landed modules after that).
  // A prompt with an explicit DELIVERABLE:/SUCCESS CHECK: contract names its
  // own small output set; do not turn it into a 30-module big-build plan or
  // hold its writes behind module order gates.
  const bigBuild = hasDeliverableContract(originalRequest)
    ? { needed: false, reason: '', targetLines: null }
    : detectBigBuild(originalRequest);
  if (bigBuild.needed) metrics.bigBuild = bigBuild;
  // Ordered module plan (case 11): code + its tests module by
  // module, README last. The order gate and per-module checkpoint
  // below enforce it; narration reports module/lines progress.
  const stagedDeliverables = activeBigPrompt?.deliverables || agent.promptContext?.deliverables || [];
  const namedFilePlan = bigBuildPlan(originalRequest, { deliverables: stagedDeliverables });
  const namedDurablePlan = [...new Set([...(namedFilePlan?.order || []), ...stagedDeliverables]
    .map((f) => String(f ?? '').replace(/^\.\//, '').trim()).filter(Boolean))];
  let bigPlan = bigBuild.needed ? namedFilePlan : null;
  const bigSalvaged = new Set();
  let bigModuleSteps = { path: null, count: 0, ceilings: 0 };
  const bigState = () => bigPlan && root ? moduleCheckpointState(bigPlan, {
    linesOf: (f) => metrics.fileLines?.[f]?.lines ??
      (existsSync(path.join(root, f))
        ? (() => { try { return readFileSync(path.join(root, f), 'utf8').split('\n').length; } catch { return null; } })()
        : null),
    exists: (f) => existsSync(path.join(root, f)),
    salvaged: bigSalvaged,
  }) : null;
  if (bigPlan?.modules.length) metrics.bigBuildPlan = bigPlan.order;
  // Deterministic local scaffold (speed, 2026-12-18): directories +
  // package.json created instantly here instead of costing model
  // steps at 20-50s each. No code files, nothing stubbed; existing
  // package.json is never touched.
  if (bigPlan?.modules.length && root && !chatIntent.chat) {
    try {
      const scaffold = bigBuildScaffold(bigPlan, originalRequest);
      for (const dir of scaffold.dirs) await fs.mkdir(path.join(root, dir), { recursive: true });
      let scaffolded = scaffold.dirs.length ? `dirs ${scaffold.dirs.join(', ')}` : '';
      if (scaffold.planFile?.path) {
        const planAbs = path.join(root, scaffold.planFile.path);
        if (!existsSync(planAbs)) {
          await fs.mkdir(path.dirname(planAbs), { recursive: true });
          await fs.writeFile(planAbs, scaffold.planFile.content);
          scaffolded += `${scaffolded ? ' + ' : ''}${scaffold.planFile.path}`;
        }
      }
      if (scaffold.packageJson) {
        const pkgAbs = path.join(root, scaffold.packageJson.path);
        let existingPkg = null;
        try { existingPkg = await fs.readFile(pkgAbs, 'utf8'); } catch { /* missing */ }
        const genericScaffold = existingPkg && (() => {
          try {
            const p = JSON.parse(existingPkg);
            return p?.type === 'module' && p?.private === true && p?.scripts?.test === 'node --test' &&
              !p.dependencies && !p.devDependencies && !p.main &&
              Object.keys(p).every((k) => ['type', 'private', 'scripts'].includes(k));
          } catch { return false; }
        })();
        if (!existingPkg || genericScaffold) {
          await fs.writeFile(pkgAbs, scaffold.packageJson.content);
          scaffolded += `${scaffolded ? ' + ' : ''}package.json`;
        }
      }
      if (!cleanScreen) if (scaffolded) console.log(C.dim(`  [big-build] Scaffolded locally: ${scaffolded} (no model step spent)`));
    } catch { /* scaffold is an optimization; the model can still mkdir */ }
  }
  // Spec step (plain-request authoring): no pre-seeded spec and no
  // deterministic spec fallback. A plain CRUD/CLI/API big build starts
  // by authoring app-spec.json through the app_spec tool (schema
  // validation + bounded repair); code writes are held until the
  // spec passes and expands. If the model cannot produce a valid spec
  // within the bounded attempts, the turn stops with the exact errors
  // and writes no stubs.
  const SPEC_MAX_ATTEMPTS = 4;
  const SPEC_MAX_STEPS = 8;
  const specLayoutHint = layoutFromNamedFiles(bigPlan?.order || []);
  const specFeatures = featureHintForPrompt(originalRequest);
  const specStep = root && !chatIntent.chat ? specStepEligible(originalRequest) : null;
  const specTargetLines = Number(specStep?.targetLines) || Number(bigBuild?.targetLines) || 1000;
  const specPhase = {
    active: false, authored: false, failures: 0, steps: 0,
    lastErrors: [], lastResult: '',
  };
  if (specStep && root) {
    let existingValid = false;
    try {
      if (existsSync(path.join(root, SPEC_FILE_REL))) {
        const parsed = JSON.parse(readFileSync(path.join(root, SPEC_FILE_REL), 'utf8'));
        const built = buildSpecFromCompact(parsed, { layout: specLayoutHint });
        existingValid = Boolean(!(built.errors?.length) && built.gateOk);
      }
    } catch { existingValid = false; }
    if (existingValid) {
      specPhase.authored = true;
      metrics.specAuthored = { specPath: SPEC_FILE_REL, resumed: true };
    } else {
      specPhase.active = true;
      metrics.specStep = { needed: true, targetLines: specStep.targetLines, reason: specStep.reason };
      if (!cleanScreen) if (existsSync(path.join(root, SPEC_FILE_REL))) console.log(C.amber('  [spec] Existing app-spec.json is not schema-valid; repair it with app_spec before any code write.'));
    }
  }
  const specNote = specPhase.active ? initialSpecNote(originalRequest, { layout: specLayoutHint }) : null;
  // Durable file plan + landed modules on disk: a killed run resumes at the
  // next unfinished module instead of restarting or re-authoring the spec.
  let activeBuildState = root ? await readBuildState(root) : null;
  if (!activeBuildState && resumedTask?.buildState?.plan?.length && root) {
    activeBuildState = makeBuildState(resumedTask.buildState);
    await writeBuildState(root, activeBuildState).catch(() => null);
  }
  if (activeBuildState && !(
    checkpointRelates({ prompt: activeBuildState.prompt || '' }, originalRequest) ||
    isSameTaskPrompt(activeBuildState.prompt || '', originalRequest)
  )) {
    activeBuildState = null;
  }
  // A multi-file build (4+ named or staged files) gets a durable file plan
  // even when it is not a thousands-of-lines big build. Each landed file is
  // saved after every write, each slice resumes at the next unfinished file,
  // and the run keeps landing files until all are done and verified.
  const resumingDurableBuild = Boolean(activeBuildState?.landed?.length);
  const namedDurableOnly = !bigBuild.needed && !activeBigPrompt && !agent.promptContext &&
    !hasDeliverableContract(originalRequest);
  if (!activeBuildState && root && !chatIntent.chat && !agent.isSubagent &&
      namedDurableOnly && namedDurablePlan.length >= 4) {
    activeBuildState = makeBuildState({
      prompt: originalRequest,
      plan: namedDurablePlan.slice(0, 200),
      phase: 'planned',
      targetLines: bigBuild?.targetLines ?? null,
      minModules: parseBuildTargets(originalRequest).minModules || 0,
    });
  }
  // The durable build state is authoritative for module order after a resume.
  // bigBuildPlan() re-derives order from the prompt and moves docs/tests last;
  // if the saved plan put a module such as SETTLE.md earlier, the old order
  // gate held that exact next module forever. Keep the saved order so next,
  // current and phase all agree.
  if (activeBuildState?.plan?.length && bigPlan) {
    const savedOrder = activeBuildState.plan.filter(Boolean);
    const moduleByPath = new Map(bigPlan.modules.map((m) => [m.path, m]));
    const modules = [];
    for (const p of savedOrder) {
      if (bigPlan.tests.includes(p)) continue;
      const known = moduleByPath.get(p);
      if (known) modules.push(known);
      else if (!bigPlan.docs.includes(p)) {
        modules.push({ path: p, test: null, minLines: bigPlan.minLines || null, budgetLines: null, testBudgetLines: null });
      }
    }
    bigPlan = {
      ...bigPlan,
      order: savedOrder,
      modules: modules.length ? modules : bigPlan.modules,
      tests: savedOrder.filter((p) => bigPlan.tests.includes(p)),
      docs: savedOrder.filter((p) => bigPlan.docs.includes(p)),
    };
  }
  const persistBuildState = async (updates = {}) => {
    if (!root || chatIntent.chat || agent.isSubagent) return null;
    try {
      const base = activeBuildState || {};
      const stepPlan = (Array.isArray(planSteps) ? planSteps : [])
        .map((s) => /(?:^|\s)([\w./-]+\.(?:mjs|js|cjs|ts|py|json|md|html|css|sh))\b/.exec(String(s?.text ?? ''))?.[1] || '')
        .filter(Boolean);
      let plan = updates.plan ?? (base.plan?.length ? base.plan : (bigPlan?.order?.length ? bigPlan.order : stepPlan));
      plan = [...new Set((plan || []).map(String).filter(Boolean))];
      const landedMap = new Map();
      for (const entry of (base.landed || [])) {
        if (entry?.path) landedMap.set(entry.path, { path: entry.path, lines: Number(entry.lines) || 0 });
      }
      for (const entry of (updates.landed || [])) {
        if (entry?.path) landedMap.set(entry.path, { path: entry.path, lines: Number(entry.lines) || 0 });
      }
      const diskPaths = new Set([
        ...landedMap.keys(), ...changed, ...(updates.extraPaths || []),
        ...(plan || []),
      ]);
      for (const rel of diskPaths) {
        if (!rel) continue;
        try {
          const text = await fs.readFile(path.join(root, rel), 'utf8');
          landedMap.set(rel, { path: rel, lines: countLines(text) });
        } catch { /* missing files are removed below */ }
      }
      for (const rel of [...landedMap.keys()]) {
        if (!existsSync(path.join(root, rel))) landedMap.delete(rel);
      }
      const landed = [...landedMap.values()];
      const phase = updates.phase ?? base.phase ?? (generatedSuitePresent(root) ? 'generated' : 'planned');
      activeBuildState = makeBuildState({
        prompt: base.prompt || originalRequest,
        targetLines: updates.targetLines ?? base.targetLines ?? (Number(specTargetLines) || null),
        minModules: updates.minModules ?? base.minModules ?? (parseBuildTargets(originalRequest).minModules || 0),
        plan, landed, phase,
        specAuthored: updates.specAuthored ?? base.specAuthored ?? specPhase.authored,
      });
      await writeBuildState(root, activeBuildState);
      metrics.buildState = {
        phase: activeBuildState.phase, next: activeBuildState.next,
        plan: activeBuildState.plan.length, landed: activeBuildState.landed.length,
      };
      metrics.buildStatePlan = activeBuildState.plan.length;
      metrics.priorLandedFiles = activeBuildState.landed.map((m) => m.path);
      return activeBuildState;
    } catch { return null; }
  };
  if (root && !chatIntent.chat && !agent.isSubagent && (bigPlan?.order?.length || activeBuildState)) {
    await persistBuildState({
      plan: activeBuildState?.plan?.length ? activeBuildState.plan : (bigPlan?.order || []),
      phase: activeBuildState?.phase || 'planned',
      specAuthored: activeBuildState?.specAuthored || specPhase.authored,
    });
    if (activeBuildState?.landed?.length) {
      if (!cleanScreen) console.log(C.amber(`  [build-state] Resuming from durable build state: ${buildStateProgressLine(activeBuildState)}.`));
    }
  }
  const buildStateNote = activeBuildState?.landed?.length
    ? buildStateResumeNote(activeBuildState)
    : activeBuildState?.plan?.length
      ? `[Build state] Durable file plan: ${activeBuildState.plan.join(' -> ')}. No modules landed yet; start at ${activeBuildState.plan[0]}. Do not restart or skip planned modules.`
      : '';
  const bigNoteBase = chatIntent.chat || resumedResearch || resumedContinuation ? null
    : bigBuildNote(originalRequest) && bigPlan?.order.length
      ? `${bigBuildNote(originalRequest)} Build order: ${bigPlan.order.join(' -> ')}.`
      : bigBuildNote(originalRequest);
  const bigNote = bigNoteBase;
  // Money playbook (Dec 17): card-to-crypto/wallet tasks research
  // providers live and do exact fee math before any buy; offered
  // card/seed/key material is refused + redirected, never recorded.
  const money = chatIntent.chat || resumedContinuation ? null : moneyNote(originalRequest);
  const layered = [money, anchorNote, specNote, buildStateNote, bigNote, howNote, fixNote].filter(Boolean).join('\n');
  if (chatIntent.chat) messages.push({ role: 'user', content: CHAT_ONLY_NOTE });
  else {
    const startNote = integrationNote ? (layered ? `${integrationNote}\n${layered}` : integrationNote)
      : searchFirst ? '[Search first] ' + searchFirst + (layered ? `\n${layered}` : '')
        : layered;
    if (startNote) {
      // On a fresh turn the start notes belong with the task prompt, not as
      // a separate newer user message. On an auto-continue slice the task is
      // carried in resumedTask, and the note stays a new last message so the
      // model sees the updated durable next file after the slice target lands.
      if (resumedContinuation) messages.push({ role: 'user', content: startNote });
      else appendUserNote(startNote);
    }
  }
  let todoNudges = 0;
  // Nudge for the output-artifact gate below. Capped at 2 per turn, like the
  // todo gate; past that the turn stops as incomplete instead of looping.
  let outputNudges = 0;
  let specNudges = 0;
  let literalNudges = 0;
  let driftNudges = 0;
  let stemDriftNudges = 0;
  const researchTargets = new Map();
  let lastStemNudgeStep = -99;
  let specFinishNudges = 0;
  // Nudge for the citation gate below: same 2-per-turn cap as the artifact
  // gate, then the turn stops as incomplete instead of looping.
  let citationNudges = 0;
  let groundingNudges = 0;
  const evidenceLedger = new EvidenceLedger();
  const attemptRecords = [];
  agent.evidenceLedger = evidenceLedger;
  // Nudge for the stage gate below: same 2-per-turn cap; past that the
  // existing finish logic below decides (unverified_changes).
  let stageNudges = 0;
  // Nudge for the no-simulation gate below: same 2-per-turn cap; past
  // that the turn stops incomplete (simulation_unresolved) instead of
  // letting fake work conclude as verified.
  let simulationNudges = 0;
  let realTxNudges = 0;
  let lastRealTxProgressKey = '';
  // Separate simulation / real transaction state, from recorded facts only.
  const persistRealTxState = (patch = {}) => {
    const prev = metrics.realTx && typeof metrics.realTx === 'object' ? metrics.realTx : {};
    metrics.realTx = {
      required: true,
      simulation: patch.simulation !== undefined ? patch.simulation : (prev.simulation || 'not_run'),
      simulationError: patch.simulationError !== undefined ? patch.simulationError : (prev.simulationError || null),
      realTx: patch.realTx !== undefined ? patch.realTx : (prev.realTx || 'not_run'),
      txHash: patch.txHash !== undefined ? patch.txHash : (prev.txHash || null),
      error: patch.error !== undefined ? patch.error : (prev.error || null),
      beforeLine: patch.beforeLine !== undefined ? patch.beforeLine : (prev.beforeLine || null),
      afterLine: patch.afterLine !== undefined ? patch.afterLine : (prev.afterLine || null),
    };
    return deriveRealTxState({ prompt: originalRequest, metrics });
  };
  const currentRealTxState = () => deriveRealTxState({ prompt: originalRequest, metrics });
  const realTxBlockLine = (state, issue) => `${realTxReportLine(state)}. The run did NOT run the real transaction: ${issue.reason}.`;
  const blockRealTxFinish = () => {
    if (!realTxRequired) return null;
    const state = currentRealTxState();
    const issue = realTxFinishIssue(state);
    if (!issue) return null;
    const line = realTxBlockLine(state, issue);
    if (realTxNudges < 2 && claimFinishNudge('real-tx')) {
      realTxNudges += 1;
      console.log(C.amber(`  [real-tx] ${line} Asking for the real transaction test (round ${realTxNudges}/2).`));
      messages.push({ role: 'user', content: realTxNudge(state) });
    } else {
      console.log(C.red(`  [real-tx] ${line}`));
    }
    metrics.remainingDeliverables = [...new Set([...(metrics.remainingDeliverables || []).filter((x) => !/real transaction test:/i.test(String(x))), issue.item])];
    noteUnverified('real transaction test', issue.reason, 'run the real transaction test against a local chain or testnet stub and report the transaction hash or the real error');
    return { state, issue, line };
  };
  // Nudge for the research-first gate below: same 2-per-turn cap;
  // past that the turn stops incomplete (research_unresolved)
  // instead of letting guessed integration code conclude as done.
  let researchNudges = 0;
  // Nudge for the self-review gate below: exactly one quality pass
  // on a build task, claimed from the shared finish-nudge budget.
  let selfReviewNudges = 0;
  // A turn that stops early leaves a bounded record for its session
  // so a later process can resume the thread. Best effort: a read-only
  // workspace or a failed write must never break the turn. A sub-agent turn
  // never writes one: its state lives in the parent's transcript, and a
  // checkpoint in the parent's workspace would hijack the parent's next turn.
  // A stateless one-shot has no session to resume from, so its own
  // 'unsaved' checkpoint is the only way a re-run can pick up the work.
  // Save it only when real progress exists: a run that died before doing
  // anything writes nothing, so print turns and failed starts leave no
  // litter (live 2026-12-10: a debug probe died on provider failure
  // after edits and a failed check, with no checkpoint to resume from).
  // A stateless run never reads or writes another session's checkpoint.
  const statelessProgress = () =>
    hasImplementationChange(changed) || planSteps.length > 0 ||
    todoItems.some((t) => t.status === 'completed' || t.status === 'in_progress') ||
    progress.outputWritten || progress.tested;
  let pendingToolState = null;
  let lastCheckpointFailure = null;
  const saveTaskCheckpoint = async (stopReason) => {
    lastCheckpointFailure = null;
    if (!root || agent.isSubagent) return null;
    // A substantive task that died before any tool ran (provider
    // wipeout on step 1) still leaves a checkpoint: the prompt is the
    // work to resume. Only plain chat with no progress writes nothing.
    const substantive = progress.coding || progress.outputFile || planSteps.length ||
      outageEligibleTask({ request: originalRequest, resumed: Boolean(resumedTask) });
    if (agent.statelessOneShot && !statelessProgress() && !(substantive && !isContinuationRequest(originalRequest))) return null;
    try {
      // Keep the real task across repeated drops; "continue" is not a task description.
      // Earlier evidence is saved for context only, not used as proof of completion.
      // A second timeout after "continue" must not replace the saved task
      // with those two words. Carry observations for research as well as code.
      const state = resumedTask ? {
        ...progress,
        coding: Boolean(recoveredCoding) || progress.coding,
        inspected: progress.inspected || resumedTask.inspected,
        changed: hasImplementationChange(changed) || resumedTask.changed,
        tested: progress.tested || resumedTask.tested,
        // A resume prompt that names no file must not erase the
        // recorded deliverable from the next checkpoint; once erased
        // no later "continue" could ever name it again. A new file
        // named this turn replaces it, with its own written state.
        outputFile: progress.outputFile || resumedTask.outputFile || null,
        // Written state is not carried: it is re-observed each turn,
        // so a file deleted since the checkpoint is never reported
        // as saved on the strength of an old record.
        outputWritten: progress.outputWritten,
        urls: [...new Set([...(progress.urls || []), ...(resumedTask.remainingUrls || [])])],
      } : progress;
      const checkpoint = checkpointSnapshot(state, {
        prompt: redactSecrets(resumedTask?.prompt || originalRequest),
        // Carry original hash: rehashing truncated resumed prompt
        // orphaned jobs/partial/packet after one resume.
        promptHash: resumedTask?.promptHash || null,
        promptPath: activeBigPrompt?.path ?? resumedTask?.promptPath ?? null,
        stopReason,
        sessionId: agent.sessionId ?? null,
        plan: planSteps.length ? planSteps : resumedTask?.plan,
        modules: [...new Map([...(resumedTask?.modules ?? []), ...Object.values(metrics.fileLines || {})]
          .filter((m) => m?.path).map((m) => [m.path, m])).values()],
        citationRequired: citationsRequired(flow),
        changedFiles: [...new Set([...(resumedTask?.changedFiles ?? []), ...changed])],
        checks: metrics.summaryChecks?.length ? metrics.summaryChecks : (resumedTask?.checks ?? []),
        verification: metrics.verification,
        observedCheck,
        thinkingNotes: thinkingNotesSummary(thinkingNotes),
        parkedRoutes: metrics.parkedRoutes ?? resumedTask?.parkedRoutes ?? [],
        unverified: metrics.unverified ?? resumedTask?.unverified ?? null,
        toolResults: metrics.toolResults,
        pendingTool: pendingToolState,
        completionState: completionState(metrics).state,
        externalEffects,
        buildState: activeBuildState,
        hordeJobs: [...(resumedTask?.hordeJobs || []), ...(metrics.hordeJobs || [])], // fresh terminal status last
        failurePacket: metrics.failurePacket || resumedTask?.failurePacket || null,
        partial: (() => {
          // Long-form partial (target/minWords/provenance) wins over
          // streamed tail; rebind to checkpoint identity (produced
          // this turn for this task, hash may be of the new prompt).
          if (metrics.partial?.text) return { ...metrics.partial,
            promptHash: resumedTask?.promptHash || metrics.partial.promptHash || null };
          const t = `${streamedThisReply || ''}${streamGate.held || ''}`.trim();
          return t.length >= 20 ? { text: t, target: progress.outputFile || null } : (resumedTask?.partial || null);
        })(),
      });
      const result = await writeTaskCheckpointDetailed(root, checkpoint);
      if (!result.ok) lastCheckpointFailure = result;
      return result.ok ? result.path : null;
    } catch (err) {
      lastCheckpointFailure = {
        ok: false,
        path: checkpointPath(root, agent.sessionId ?? null),
        error: String(err?.message || err || 'unknown error'),
      };
      return null;
    }
  };
  if (!agent.isSubagent) {
    activeCheckpointFlush = async (reason = 'interrupted') => {
      // Persist the durable build plan/landed modules before the task
      // checkpoint, so a SIGTERM or Ctrl-C resume restores both files and state.
      await persistBuildState({}).catch(() => null);
      await saveTaskCheckpoint(reason);
    };
    // Parent sink for subagent pending records (audit 471): the
    // inner call replaces the parent's `task` record while it is
    // in flight; clearing only applies to that exact effect, so a
    // concurrent batch sibling's record is never wiped by another.
    activePendingToolSink = async (pending, sinkRoot, clearEffectId = null) => {
      if (sinkRoot && root && sinkRoot !== root) return;
      if (clearEffectId) {
        if (pendingToolState?.effectId !== clearEffectId) return;
        pendingToolState = null;
      } else {
        pendingToolState = pending;
      }
      await saveTaskCheckpoint('interrupted').catch(() => null);
    };
    currentWorkspace = root || currentWorkspace;
    if (agent.sessionId) currentSessionId = agent.sessionId;
  }
  const reportTaskCheckpoint = async (reason) => {
    if (!metrics.unverified) {
      // Exact ending state, per reason: which check, why it has not
      // passed, and the next step. No ending gets a vague label.
      const missing = anchor.deliverables.filter((f) => !changed.has(f));
      const openSuffix = missing.length ? `; still open: ${missing.join(', ')}` : '';
      const reasons = {
        cancelled: 'the turn was cancelled before finishing',
        budget: 'the time budget ran out before the task finished',
        simulation_unresolved: 'simulation markers remain in the changed files',
        research_unresolved: 'integration code was written without the research to ground it',
        todos_open: 'todo items are still open',
        output_file_unwritten: `the named output file was never written${openSuffix}`,
        output_file_uncited: 'the output file lacks the required citations',
        answer_uncited: 'the answer lacks the required citations',
        spec_drift_unresolved: `the work drifted from the named deliverables${openSuffix}`,
        repeated_tool_call: 'the model kept repeating the same tool call',
        repeated_failures: 'the same check kept failing the same way',
        research_without_writing: 'research ran without any file being written',
        verification_failed: 'the check ran and failed; no passing rerun followed',
        task_blocked: 'the task is blocked',
        no_implementation_evidence: 'no implementation was observed',
        no_change_evidence: 'no successful edit was observed',
        finish_check_failed: 'the deterministic finish check failed (a named deliverable is missing or invalid)',
        request_lines_unmet: 'one or more lines of the original request are unmet or unproven',
      };
      noteUnverified(observedCheckCommand || agent.verify?.command || 'project check',
        (reasons[reason] || `turn stopped before finishing (${reason})`) +
          (missing.length && !reasons[reason]?.includes('still open') ? openSuffix : ''),
        missing.length
          ? `resume the task to finish ${missing[0]}, then the check runs`
          : 'resume the task from the checkpoint; the check runs before finishing');
    }
    // Unresolved checks are summary facts: the closing summary (printed
    // once by turn() on every ending) names them instead of a second box.
    for (const [command, state] of pendingProjectChecks) {
      recordSummaryCheck(metrics.summaryChecks, command, state === 'failed' ? 'failed' : 'stale');
    }
    if (!root || agent.isSubagent) return;
    const savedTask = await saveTaskCheckpoint(reason);
    if (metrics.hordePause) {
      if (savedTask) metrics.hordePauseRecovery = 'Task saved. Resume from the checkpoint when a provider is available.';
      else {
        const target = lastCheckpointFailure?.path || checkpointPath(root, agent.sessionId ?? null);
        metrics.hordePauseRecovery = `Task checkpoint could not be saved at ${target}; state is kept in memory.`;
      }
      return;
    }
    if (!savedTask) {
      // A stateless run with no progress writes nothing by design; a
      // failed write is best-effort and never breaks the turn. Name the
      // exact path and reason in one clear line, and keep going.
      if (!agent.statelessOneShot) {
        const target = lastCheckpointFailure?.path || checkpointPath(root, agent.sessionId ?? null);
        console.log(C.amber('  ' + checkpointFailureLine(lastCheckpointFailure, target)));
      }
      return;
    }
    // When the same run will auto-continue, say that instead of asking the
    // owner to type continue; only a real ending names the resume path.
    const autoContinues = agent.autoContinue !== false && !agent.isSubagent && agent.qualityGates &&
      !agent.metrics?.plainChat && autoContinueDecision(metrics, {}).action === 'continue';
    if (!cleanScreen) if (autoContinues) console.log(C.dim('  [recovery] Task checkpoint saved; continuing the task automatically.'));
    // A one-shot process exits, so it cannot continue in the same session.
    // Name the real resume path: --resume for a named session, a same-prompt
    // re-run for a stateless one (its 'unsaved' checkpoint).
    else if (agent.oneShot && agent.sessionId) { if (!cleanScreen) console.log(C.dim(`  [recovery] Task checkpoint saved. Resume it with: termux-code --resume ${agent.sessionId} -p "continue"`)); }
    else if (agent.oneShot) { if (!cleanScreen) console.log(C.dim('  [recovery] Task checkpoint saved. Re-run the same prompt in this workspace to pick up from it.')); }
    else { if (!cleanScreen) console.log(C.dim('  [recovery] Task checkpoint saved. The same run continues automatically; /resume picks it up in a new session.')); }
  };
  // No closing box here: turn() prints one end-of-task summary on every
  // ending (verified, unverified, blocked, provider-dead) from the facts
  // recorded in metrics, so a run never just stops without saying what
  // it did. Printing inside the finish paths only covered some endings.
  // Wall-clock deadline (autopilot): a turn that outlives its budget stops
  // instead of running until something kills the process (live 2026-12-02:
  // one 90s-budget turn ran 1028s). Checked before every model call and
  // every tool call; an in-flight model call is aborted through
  // agent.abortSignal, which the caller fires at the deadline. A running
  // tool is never killed mid-flight — the turn stops after it returns, so
  // no zombie work mutates files after the budget is spent. agent.now is
  // injectable for tests; the default is the real clock.
  // Deterministic build finish (assigned once the finish helpers exist):
  // verifies tests + smoke locally and concludes verified without another
  // model reply when the generated app already passes.
  let attemptBuildFinish = async () => null;
  const now = agent.now ?? Date.now;
  const deadlineMs = Number.isFinite(agent.deadlineMs) ? agent.deadlineMs : null;
  const budgetSpent = () =>
    (deadlineMs !== null && now() >= deadlineMs) || agent.abortSignal?.aborted === true;
  const stopForBudget = async () => {
    if (agent.abortSignal?.aborted && (deadlineMs === null || now() < deadlineMs)) {
      metrics.stopReason = 'cancelled';
      if (!cleanScreen) console.log(C.dim('  [interrupt] Turn cancelled; the session is still here.'));
      await reportTaskCheckpoint('cancelled');
      return null;
    }
    // A build already on disk that passes tests + smoke finishes verified even
    // at the wall-clock deadline; no model reply is needed for that.
    if (root && generatedSuitePresent(root)) {
      const built = await attemptBuildFinish('instead of stopping on the build wall-clock budget');
      if (built) return built;
    }
    // A deadline that lands after the work verified is a natural
    // stop, not an incomplete task.
    const verified = await concludeVerifiedIfDone('instead of stopping on the time budget');
    if (verified) return verified;
    const budgetText = agent.buildBudgetMs
      ? `Build wall-clock budget (${buildBudgetLabel(agent.buildBudgetMs)}) reached`
      : 'Time budget reached';
    const resumePath = agent.oneShot
      ? (agent.sessionId
        ? `termux-code --resume ${agent.sessionId} -p "continue"`
        : 're-run the same prompt in this workspace (saved checkpoint) with a larger --build-budget')
      : 'resume in this session, or rerun with a larger --build-budget';
    const autoContinueHandles = agent.autoContinue !== false && !agent.isSubagent && agent.qualityGates &&
      !metrics.plainChat;
    metrics.stopReason = 'budget';
    metrics.budgetSpent = true;
    metrics.wallBudgetReached = true;
    metrics.budgetResume = resumePath;
    metrics.budgetLimitMs = agent.buildBudgetMs || null;
    noteUnverified(observedCheckCommand || agent.verify?.command || 'build verification',
      `${budgetText.toLowerCase()} before the build was verified; the time slice ended`,
      autoContinueHandles
        ? 'the same run checks progress and starts a fresh slice while work remains'
        : `re-run the same prompt to resume from the saved build state and checkpoint, or raise --build-budget; resume: ${resumePath}`);
    // A spent slice is a boundary for an auto-continuing run: the caller
    // checks progress and starts a fresh slice of the same length with the
    // checkpoint, files, plan and checks carried over. A non-auto call
    // still stops here with the checkpoint and resume path.
    console.log(C.amber(autoContinueHandles
      ? `  [budget] ${budgetText}; time slice ended (${metrics.toolResults} tool result(s) recorded). Checking progress for a fresh slice in the same run.`
      : `  [budget] ${budgetText}; stopping without asking the model for more work (${metrics.toolResults} tool result(s) recorded). Resume: ${resumePath}`));
    await reportTaskCheckpoint('budget');
    if (agent.checkpoint) {
      try { await agent.checkpoint(); }
      catch { if (!cleanScreen) console.log(C.amber('  [session] Checkpoint failed; recent progress may not be saved.')); }
    }
    return null;
  };
  // Effort sizes a window, not the whole turn. A capped number of extra
  // windows is available when work is still in flight.
  const windowSize = Math.min(agent.reasoning?.maxSteps ?? agent.maxSteps ?? MAX_STEPS, chatIntent.chat ? 4 : 40);
  // Four extensions (five windows) instead of two: a job that was still making
  // real progress used to be cut off at three windows and handed back half done.
  // The loop detector below, not the window count, is what stops a model that
  // is going round in circles.
  const maxContinuations = chatIntent.chat || agent.autoContinue === false ? 0 : (Number.isInteger(agent.maxContinuations) && agent.maxContinuations >= 0 ? agent.maxContinuations : 4);
  const maxTurns = Number.isInteger(agent.maxTurns) && agent.maxTurns > 0 ? agent.maxTurns : null;
  const budget = maxTurns ? Math.min(maxTurns, windowSize * (maxContinuations + 1)) : windowSize * (maxContinuations + 1);
  let spent = 0;
  // Per-turn recovery counters. Each is capped so a stubborn model still stops.
  let stallNudges = 0;
  let toolClaimNudges = 0;
  let noChangeRetries = 0;
  let focusPhaseSeen = '';
  let pendingStepFailureNotice = '';
  let stepToolResults = [];
  let stepToolResultsPhase = '';
  const pendingProjectChecks = new Map();
  const repairedProjectChecks = new Set();
  let projectRepairPrompted = false;
  let finishCheckReruns = 0;
  // Consecutive steps that never did any work (unknown tool, unavailable
  // sub-agent, malformed call, decline). A model debugging real failures
  // still gets room; a loop of refusals is warned once, then stopped.
  let errorStreak = Number(agent._stagedErrorStreak || 0);
  let errorWarned = Boolean(agent._stagedErrorWarned);
  // Identical failing calls (lib/repeat-guard.mjs): held before the
  // third run, route escalated on the second failure, honest stop
  // with checkpoint when the model repeats anyway.
  const repeatGuard = new RepeatGuard();
  const actionFailures = new Map();
  const actionFallbackDone = new Set();
  const promptPathGuard = new PromptPathGuard({ sectionReadCounts: agent._promptSectionReadCounts });
  // Research-kit just-in-time prompt reads: the detailed module specs are
  // ~19k chars, more than the keyless route keeps in context, so a model
  // that reads S02-S13 up front burns its chunk and loses the early
  // sections to compaction (live 2026-12-20 attempt 07: 17 reads, zero
  // code files). Hold prompt reads to the next missing deliverable's exact
  // section, once, then make the model write that file before the next read.
  const researchKitOrder = [
    'package.json', 'src/base64url.mjs', 'src/pkce.mjs', 'src/datetime.mjs',
    'src/json.mjs', 'src/cache.mjs', 'src/http.mjs', 'src/cli.mjs',
    'test/standards.test.mjs',
  ];
  const researchKitSpecLines = {
    'src/base64url.mjs': [132, 156], 'src/pkce.mjs': [157, 173],
    'src/datetime.mjs': [174, 193], 'src/json.mjs': [194, 204],
    'src/cache.mjs': [205, 223], 'src/http.mjs': [224, 239],
    'src/cli.mjs': [240, 255], 'test/standards.test.mjs': [256, 269],
  };
  const researchKitReads = new Map();
  const researchKitPrompt = () => Boolean(root && !chatIntent.chat && stagedPromptContext &&
    /test\/standards\.test\.mjs/.test(originalRequest) &&
    /src\/base64url\.mjs/.test(originalRequest) && /research\.md/.test(originalRequest));
  const researchKitPackageOk = () => {
    try {
      const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
      return pkg?.type === 'module' && pkg?.private === true &&
        String(pkg?.scripts?.test || '').trim() === 'node --test test/standards.test.mjs';
    } catch { return false; }
  };
  // Per-file verification before moving on: a just-written module must pass
  // node --check and export its required functions. A bad rewrite (live
  // 2026-12-20: pkce.mjs overwritten with a 301-byte syntax error) becomes
  // the next target, so it is repaired before later files are written.
  const researchKitBadCache = new Map();
  const researchKitProblemShown = new Map();
  let researchKitInjectedKey = null;
  const researchKitFileProblem = (rel) => {
    if (!/\.[cm]?js$/.test(rel)) return null;
    const abs = path.join(root, rel);
    let st;
    try { st = statSync(abs); } catch { return null; }
    const key = `${rel}:${st.size}:${st.mtimeMs}`;
    if (researchKitBadCache.has(key)) return researchKitBadCache.get(key);
    let problem = null;
    const scrubRoot = (text) => String(text || '').split(`${root}${path.sep}`).join('').split(String(root)).join('.').replace(/\s+/g, ' ').trim();
    try {
      const syn = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8', timeout: 10_000 });
      if (syn.status !== 0) {
        problem = `syntax check failed: ${scrubRoot(syn.stderr || syn.stdout || '').slice(-180)}`;
      } else {
        const exportsNeeded = RESEARCH_KIT_MODULE_EXPORTS[rel];
        if (exportsNeeded?.length) {
          const probe = `const m = await import('./${rel}'); const missing = ${JSON.stringify(exportsNeeded)}.filter((k) => typeof m[k] !== 'function'); if (missing.length) { console.error('missing exports: ' + missing.join(', ')); process.exit(2); }`;
          const res = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: root, encoding: 'utf8', timeout: 10_000 });
          if (res.status !== 0) {
            problem = `module check failed: ${scrubRoot(res.stderr || res.stdout || 'import failed').slice(0, 180)}`;
          } else {
            const smoke = RESEARCH_KIT_SMOKE_JS[rel];
            if (smoke) {
              const smokeRes = spawnSync(process.execPath, ['--input-type=module', '-e', smoke], { cwd: root, encoding: 'utf8', timeout: 10_000 });
              if (smokeRes.status !== 0) {
                problem = `behavior check failed: ${scrubRoot(smokeRes.stderr || smokeRes.stdout || 'probe failed').slice(0, 220)}`;
              }
            }
          }
        }
      }
    } catch (err) { problem = safeFailureLine(err, { action: 'Behavior check failed', max: 180 }); }
    researchKitBadCache.set(key, problem);
    return problem;
  };
  const researchKitNextTarget = () => {
    if (!researchKitPackageOk()) return { file: 'package.json', problem: null };
    for (const f of researchKitOrder.slice(1)) {
      if (existsSync(path.join(root, f))) {
        const problem = researchKitFileProblem(f);
        if (problem) return { file: f, problem };
      }
    }
    for (const f of researchKitOrder.slice(1)) {
      if (!existsSync(path.join(root, f))) return { file: f, problem: null };
    }
    return { file: null, problem: null };
  };
  const stagedPromptContext = agent.promptContext || activeBigPrompt;
  // A staged prompt with phases gets an explicit real-transaction phase when
  // the task asks for one and no phase names it; the phase gate then cannot
  // mark the build complete after only the simulation phase.
  if (realTxRequired && stagedPromptContext && Array.isArray(stagedPromptContext.phases) &&
      stagedPromptContext.phases.length &&
      !stagedPromptContext.phases.some((p) => /real\s+transaction|real[-_ ]?tx|transaction\s+test/i.test(`${p?.id || ''} ${p?.title || ''}`))) {
    stagedPromptContext.phases = [...stagedPromptContext.phases, {
      id: 'RTX', title: 'Real transaction test', kind: 'real-tx',
      does: 'Run the real transaction test after the simulation against a local chain or testnet stub; report the transaction hash or the real error.',
      deliverables: [], verify: 'recorded real transaction test command with a transaction hash',
    }];
  }
  // Pre-edit baseline (for unchanged-starter checks) and authoritative docs
  // built from what the source files on disk actually export.
  if (root && !chatIntent.chat && !agent.isSubagent) {
    try { initialWorkspaceBaseline = await captureWorkspaceBaseline(root, originalRequest); } catch { initialWorkspaceBaseline = {}; }
  }
  const syncDocsNow = async () => {
    if (!root || chatIntent.chat || agent.isSubagent || !docTaskRequested(originalRequest)) return null;
    try {
      const doc = await writeRepoDocumentation(root, originalRequest);
      if (!doc.handled) return null;
      for (const rel of doc.written) {
        const existed = changed.has(rel);
        changed.add(rel);
        try {
          const lines = countLines(await fs.readFile(path.join(root, rel), 'utf8'));
          recordSummaryFile(metrics.summaryFiles, rel, existed ? 'updated' : 'created', `${lines} lines`);
        } catch { /* report detail is best effort */ }
      }
      if (doc.written.length) progress.changed = true;
      return doc;
    } catch { return null; }
  };
  if (root && !chatIntent.chat && !agent.isSubagent && docTaskRequested(originalRequest)) {
    const doc = await syncDocsNow();
    if (doc?.handled) {
      if (!cleanScreen) console.log(C.dim(`  [docs] Built ${doc.written.join(', ')} from ${doc.files.length} source file(s) on disk (${doc.files.reduce((n, f) => n + f.exports.length, 0)} export(s)${doc.errors.length ? `, ${doc.errors.length} unreadable` : ''}).`));
    }
  }
  if (root && !chatIntent.chat && !agent.isSubagent && pageTaskRequested(originalRequest)) {
    // Small static page tasks do not need web research; ask for the file
    // writes immediately so a slow route spends its first step on content.
    messages.push({
      role: 'user',
      content: 'This is a small static page edit in this workspace. Do not call web_search or fetch URLs. Write the complete final styles.css and index.html now with real content (no TODO, placeholder, lorem ipsum, or unchanged starter text), then reply DONE.',
    });
  }
  // Per-phase checkpoint (.termux-code/hookwatch/checkpoint.json): a timeout
  // or provider kill costs one phase, not the whole build.
  const existingPhaseCheckpoint = root && stagedPromptContext
    ? await readPhaseCheckpoint(root, stagedPromptContext.baseDir).catch(() => null)
    : null;
  const phaseSameTask = Boolean(existingPhaseCheckpoint && stagedPromptContext?.sha256 &&
    existingPhaseCheckpoint.promptSha === stagedPromptContext.sha256);
  const phaseCompleted = new Set(phaseSameTask ? existingPhaseCheckpoint.completed : []);
  const phaseFiles = new Set(phaseSameTask ? existingPhaseCheckpoint.files : []);
  const phaseCommands = [...(phaseSameTask ? existingPhaseCheckpoint.commands : [])];
  const phaseDone = new Set(phaseSameTask ? existingPhaseCheckpoint.phasesCompleted : []);
  const phaseFailed = new Map((phaseSameTask ? existingPhaseCheckpoint.failedPhases || [] : [])
    .filter((f) => f && f.id)
    .map((f) => [String(f.id), f]));
  let lastServerText = '';
  let phaseFlushChain = Promise.resolve(null);
  const phaseBeganAt = Date.now();
  const phaseStarts = new Map(
    phaseSameTask && existingPhaseCheckpoint?.phaseStartedAt && typeof existingPhaseCheckpoint.phaseStartedAt === 'object'
      ? Object.entries(existingPhaseCheckpoint.phaseStartedAt).map(([id, at]) => [String(id), Number(at)]).filter(([, at]) => Number.isFinite(at))
      : [],
  );
  const phaseTimings = phaseSameTask && Array.isArray(existingPhaseCheckpoint?.phaseTimings)
    ? existingPhaseCheckpoint.phaseTimings.map((t) => ({ ...t }))
    : [];
  const syncPhaseTimingMetrics = () => {
    metrics.phaseTimings = phaseTimings.map((t) => ({ ...t }));
    const slowest = phaseTimings.reduce((best, cur) => (!best || cur.durationMs > best.durationMs ? cur : best), null);
    metrics.slowestStep = slowest ? { ...slowest } : null;
  };
  if (phaseTimings.length) syncPhaseTimingMetrics();
  const recordPhaseTiming = (p, status) => {
    if (!p?.id || phaseTimings.some((t) => t.id === p.id)) return;
    const startedAt = phaseStarts.get(p.id) ?? phaseBeganAt;
    const durationMs = Math.max(0, Date.now() - startedAt);
    const rec = {
      id: p.id, title: p.title || '', status,
      durationMs, seconds: Number((durationMs / 1000).toFixed(1)),
      at: new Date().toISOString(),
    };
    phaseTimings.push(rec);
    syncPhaseTimingMetrics();
    if (!cleanScreen) console.log(C.dim(`  [step-time] ${rec.id} ${rec.title} ${status} in ${(durationMs / 1000).toFixed(1)}s`));
    const slowest = metrics.slowestStep;
    if (slowest && !cleanScreen) console.log(C.dim(`  [step-time] slowest step so far: ${slowest.id} ${slowest.title} ${(slowest.durationMs / 1000).toFixed(1)}s`));
  };

  const toolResultLine = (r) => `${r.tool}(${String(r.args || '').slice(0, 180)}) -> ${String(r.result || '').replace(/\s+/g, ' ').slice(0, 380)}`;
  const phaseFailureDetail = (record) => {
    const results = (record?.toolResults || []).slice(-6).map(toolResultLine).join(' | ');
    const p2 = record?.p2Fallback
      ? `; P2 fallback: ${record.p2Fallback.ok ? `wrote ${record.p2Fallback.path} from ${record.p2Fallback.source}` : `FAILED to write ${record.p2Fallback.path}: ${record.p2Fallback.error || 'unknown error'}`}`
      : '';
    const p2Error = record?.p2Error ? `; P2 write error: ${record.p2Error}` : '';
    return `${record?.reason || 'step failed'}${p2}${p2Error}${results ? `; tool results: ${results}` : ''}`;
  };

  // P2 guarantee: the server step must end with hookwatch/server.mjs on disk.
  // Prefer the last full server text the model sent (even if its write was
  // refused or failed); otherwise write the real deterministic contract server.
  const ensureP2Server = async ({ phase = null, reason = '', toolResults = [] } = {}) => {
    if (!root || !stagedPromptContext?.path) return null;
    const phases = Array.isArray(stagedPromptContext.phases) ? stagedPromptContext.phases : [];
    const p2 = phase || phases.find((p) => /server\.mjs$/i.test(String(p.deliverables?.[0] || '')));
    const rel = String(p2?.deliverables?.[0] || '').replace(/^\.\//, '');
    if (!p2 || !rel) return null;
    const abs = path.join(root, rel);
    const verifyServer = async () => {
      try {
        return await verifyPhase(root, p2, {
          commands: phaseCommands,
          canaries: stagedPromptContext.canaries || [],
          lastReply: stagedPromptContext.lastReply || '',
        });
      } catch (err) {
        return { ok: false, reason: String(err?.message || err || 'verify failed') };
      }
    };
    let existing = '';
    try { existing = await fs.readFile(abs, 'utf8'); } catch { /* missing */ }
    if (existing && existing.trim().length >= 60) {
      const existingVerdict = await verifyServer();
      if (existingVerdict.ok) {
        return { ok: true, path: rel, source: 'existing-file', bytes: Buffer.byteLength(existing) };
      }
    }
    const modelText = String(lastServerText || '').trim();
    const useModelText = modelText.length >= 120 && /(?:export|import|createServer|function|=>)/.test(modelText);
    const candidates = [];
    if (useModelText) candidates.push({ source: 'model-last-full-text', text: lastServerText });
    candidates.push({
      source: 'deterministic-contract-fallback',
      text: fallbackHookwatchServer({ base: rel.split('/')[0] || stagedPromptContext.baseDir || 'hookwatch' }),
    });
    let lastVerdictReason = '';
    for (const candidate of candidates) {
      try {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        const tmp = `${abs}.${process.pid}.fallback.tmp`;
        await fs.writeFile(tmp, candidate.text, 'utf8');
        await fs.rename(tmp, abs);
        const verdict = await verifyServer();
        if (!verdict.ok) {
          lastVerdictReason = String(verdict.reason || 'P2 gate failed').slice(0, 400);
          continue;
        }
        const lines = countLines(candidate.text);
        changed.add(rel);
        phaseFiles.add(rel);
        phaseCompleted.add(rel);
        metrics.fileLines = metrics.fileLines || {};
        metrics.fileLines[rel] = { path: rel, lines };
        recordSummaryFile(metrics.summaryFiles, rel, 'created', `${lines} lines (${candidate.source})`);
        metrics.p2ServerFallback = { path: rel, source: candidate.source, reason: String(reason || '').slice(0, 300), bytes: Buffer.byteLength(candidate.text) };
        if (!cleanScreen) console.log(C.amber(`  [P2] ${rel} was missing or incomplete; wrote it from ${candidate.source} (${lines} lines).`));
        return { ok: true, path: rel, source: candidate.source, bytes: Buffer.byteLength(candidate.text), lines };
      } catch (err) {
        lastVerdictReason = String(err?.message || err || 'write failed');
      }
    }
    const error = lastVerdictReason || 'all server candidates failed the P2 gate';
    const record = { ok: false, path: rel, reason: String(reason || '').slice(0, 300), error, toolResults: toolResults.slice(-12) };
    metrics.p2ServerError = record;
    metrics.verifyBlocker = {
      check: `write ${rel}`,
      reason: `P2 could not write a valid ${rel}: ${error}; reason: ${record.reason}; tool results: ${record.toolResults.map(toolResultLine).join(' | ')}`,
      next: `fix the write error for ${rel} (permissions/disk), then rerun P2`,
    };
    if (!cleanScreen) console.log(C.red(`  [P2] could not write ${rel}: ${error}; tool results: ${record.toolResults.map(toolResultLine).join(' | ')}`));
    return record;
  };

  const queuePhaseFlush = (patch = {}) => {
    if (!root || !stagedPromptContext?.path) return Promise.resolve(null);
    for (const p of patch.completed || []) phaseCompleted.add(p);
    for (const p of patch.files || []) phaseFiles.add(p);
    for (const id of promptPathGuard.readSectionIds()) promptPathGuard.readSections.add(id);
    if (Array.isArray(patch.commands)) phaseCommands.push(...patch.commands);
    const run = async () => {
      const completed = [...phaseCompleted];
      const readSections = [...new Set([...promptPathGuard.readSectionIds(), ...(phaseSameTask ? existingPhaseCheckpoint.readSections : [])])].sort();
      const phases = Array.isArray(stagedPromptContext.phases) ? stagedPromptContext.phases : [];
      let current = null;
      let gate = '';
      if (phases.length && !phaseStarts.size) phaseStarts.set(phases[0].id, phaseBeganAt);
      if (phases.length) {
        let idx = 0;
        while (idx < phases.length) {
          const p = phases[idx];
          if (phaseDone.has(p.id)) { idx += 1; continue; }
          if (phaseFailed.has(p.id)) { idx += 1; continue; }
          const verdict = await verifyPhase(root, p, {
            commands: phaseCommands,
            canaries: stagedPromptContext.canaries || [],
            lastReply: stagedPromptContext.lastReply || '',
          });
          if (!verdict.ok) { current = p; gate = verdict.reason || ''; break; }
          recordPhaseTiming(p, 'passed');
          phaseDone.add(p.id);
          phaseCompleted.add(`phase:${p.id}`);
          for (const f of p.deliverables || []) phaseCompleted.add(f);
          if (p.kind === 'smoke') phaseCompleted.add('smoke');
          if (p.kind === 'report') phaseCompleted.add('canary-evidence');
          idx += 1;
        }
        if (!current) current = phases.find((p) => !phaseDone.has(p.id) && !phaseFailed.has(p.id)) || null;
        if (current && !phaseStarts.has(current.id)) phaseStarts.set(current.id, Date.now());
      }
      const failedCount = phases.filter((p) => phaseFailed.has(p.id)).length;
      const phaseLabel = current
        ? `${current.id} ${current.title}${current.deliverables?.length ? ` — ${current.deliverables.join(', ')}` : ''}`
        : (phases.length ? (failedCount ? `blocked: ${failedCount} step(s) failed` : 'complete') : (stagedPromptContext.currentPhase || ''));
      let next = patch.next || nextPhaseFor({
        deliverables: stagedPromptContext.deliverables || [],
        completed,
        readSections,
        canaries: stagedPromptContext.canaries || [],
        phases,
        completedPhases: [...phaseDone],
      });
      if (!current && phases.length && failedCount) next = `failed steps: ${[...phaseFailed.keys()].join(', ')}`;
      const saved = await writePhaseCheckpoint(root, {
        promptSha: stagedPromptContext.sha256 || '',
        baseDir: stagedPromptContext.baseDir || '',
        phase: phaseLabel,
        completed,
        readSections,
        files: [...phaseFiles],
        commands: phaseCommands.slice(-200),
        phasesCompleted: [...phaseDone],
        failedPhases: [...phaseFailed.values()],
        phaseTimings,
        phaseStartedAt: Object.fromEntries(phaseStarts.entries()),
        next,
      }, stagedPromptContext.baseDir || '');
      stagedPromptContext.phaseCheckpoint = saved;
      stagedPromptContext.currentPhase = phaseLabel;
      stagedPromptContext.phaseGate = gate;
      stagedPromptContext.failedPhases = [...phaseFailed.values()];
      if (phases.length) {
        const focusPhase = current && current.deliverables?.length ? current : null;
        const focusFile = focusPhase ? String(focusPhase.deliverables[0]).replace(/^\.\//, '') : '';
        const prevFocusId = String(stagedPromptContext.focusPhaseId || '');
        if (prevFocusId && prevFocusId !== String(current?.id || '')) stagedPromptContext.lastWriteRejection = '';
        stagedPromptContext.focusPhaseId = current?.id || '';
        stagedPromptContext.focusDeliverable = focusFile;
        stagedPromptContext.nextVerify = current?.verify || '';
        stagedPromptContext.nextAction = focusFile
          ? `call write_file with {"name":"write_file","args":{"path":"${focusFile}","content":"<complete file text>"}} now${current?.verify ? `, then run: ${current.verify}` : ''}`
          : (current?.firstAction || current?.do || 'run the current phase verify command');
        if (stagedPromptContext.truncatedFor !== focusFile) stagedPromptContext.truncatedFor = '';
        stagedPromptContext.workOrder = focusPhase
          ? buildFileFocusPrompt(stagedPromptContext, focusPhase, { gate, writeRejection: stagedPromptContext.lastWriteRejection || '' })
          : buildWorkOrder(stagedPromptContext, {
            phaseId: current?.id || '', gate, completedPhases: [...phaseDone],
            writeRejection: stagedPromptContext.lastWriteRejection || '',
          });
      } else if (stagedPromptContext.workOrder) {
        stagedPromptContext.workOrder = stagedPromptContext.workOrder.replace(/^Current phase: .*$/m, `Current phase: ${phaseLabel}${next ? ` (next: ${next})` : ''}`);
      }
      return saved;
    };
    phaseFlushChain = phaseFlushChain.then(run, run).catch(() => null);
    return phaseFlushChain;
  };

  // A stalled step is marked failed and the build moves to the next pending
  // step. The whole run only ends when every remaining step has failed.
  const failCurrentStagedPhase = async ({ reason = 'repeated failures with no work', toolResults = [], stopReason = 'repeated_failures' } = {}) => {
    const phases = Array.isArray(stagedPromptContext?.phases) ? stagedPromptContext.phases : [];
    if (!phases.length) return { handled: false };
    const current = phases.find((p) => !phaseDone.has(p.id) && !phaseFailed.has(p.id));
    if (!current) return { handled: false };
    const results = (toolResults.length ? toolResults : stepToolResults).slice(-12);
    let p2Fallback = null;
    let p2Error = '';
    if (/server\.mjs$/i.test(String(current.deliverables?.[0] || '')) || current.title === 'Server') {
      p2Fallback = await ensureP2Server({ phase: current, reason, toolResults: results });
      if (p2Fallback && p2Fallback.ok === false) p2Error = p2Fallback.error || 'write failed';
    }
    const record = {
      id: current.id,
      phase: `${current.id} ${current.title}`,
      reason,
      toolResults: results,
      ...(p2Fallback ? { p2Fallback: { ok: p2Fallback.ok !== false, path: p2Fallback.path, source: p2Fallback.source || '', error: p2Fallback.error || '' } } : {}),
      ...(p2Error ? { p2Error } : {}),
      at: new Date().toISOString(),
    };
    phaseFailed.set(current.id, record);
    recordPhaseTiming(current, 'failed');
    metrics.phaseFailures = [...(metrics.phaseFailures || []), record];
    await queuePhaseFlush();
    const remaining = phases.filter((p) => !phaseDone.has(p.id) && !phaseFailed.has(p.id));
    if (remaining.length) {
      const next = remaining[0];
      errorStreak = 0;
      errorWarned = false;
      agent._stagedErrorStreak = 0;
      agent._stagedErrorWarned = false;
      agent._stagedErrorPhase = next.id;
      if (recentCalls) recentCalls.length = 0;
      promptRedirectGraceUsed = false;
      promptRedirectPending = '';
      pendingStepFailureNotice = `[STEP FAILED] ${record.phase} failed: ${phaseFailureDetail(record)}. The step is marked failed; move to the next step: ${next.id} ${next.title}.\n${stagedPromptContext.workOrder || ''}`;
      stepToolResults = [];
      stepToolResultsPhase = next.id;
      if (!cleanScreen) console.log(C.amber(`  [step] ${record.phase} marked failed (${reason}); moving to ${next.id} ${next.title}.`));
      return { handled: true, moved: true, failed: record, next };
    }
    metrics.stopReason = stopReason;
    metrics.verifyBlocker = {
      check: `${current.id} ${current.title}`,
      reason: `every remaining step failed; ${record.phase}: ${phaseFailureDetail(record)}`,
      next: `fix the failed step(s) and rerun the build; exact tool results are recorded in phaseFailures`,
    };
    if (!cleanScreen) console.log(C.red(`  [step] Every remaining step failed; last: ${record.phase}: ${phaseFailureDetail(record)}`));
    return { handled: true, moved: false, failed: record };
  };
  if (stagedPromptContext?.path && root) void queuePhaseFlush();
  // Live checkpoint/build-state summary carried by the compact continuation
  // note after a staged prompt was ingested. Route switches and later steps
  // send this instead of the original 100k prompt bytes.
  const bigPromptContinuationForTurn = () => {
    if (!stagedPromptContext?.reference) return '';
    const focus = typeof stagedPromptContext.focusDeliverable === 'string' ? stagedPromptContext.focusDeliverable.trim() : '';
    if (focus) {
      const landed = [...new Set([
        ...(activeBuildState?.landed || []).map((m) => m?.path).filter(Boolean),
        ...changed,
      ].map((f) => String(f).replace(/^\.\//, '')))].slice(0, 12);
      return landed.length ? `Files already on disk: ${landed.slice(0, 8).join(', ')}.` : '';
    }
    const parts = [];
    const plan = activeBuildState?.plan?.length ? activeBuildState.plan : (bigPlan?.order || []);
    if (plan.length) parts.push(`[Build state] File plan: ${plan.join(' -> ')}.`);
    const landed = new Set([
      ...(activeBuildState?.landed || []).map((m) => m?.path).filter(Boolean),
      ...changed,
    ].map((f) => String(f).replace(/^\.\//, '')));
    if (landed.size) parts.push(`Files already on disk: ${[...landed].slice(0, 12).join(', ')}.`);
    const next = plan.find((f) => !landed.has(String(f).replace(/^\.\//, ''))) || null;
    if (next) parts.push(`Next file to write: ${String(next).replace(/^\.\//, '')}.`);
    const open = planSteps.filter((s) => !s.done).slice(0, 3).map((s) => s.text).filter(Boolean);
    if (open.length) parts.push(`Open plan: ${open.join('; ')}.`);
    return parts.join(' ').slice(0, 1200);
  };
  const syncBigPromptContinuation = () => {
    if (!stagedPromptContext?.reference) return;
    const note = bigPromptContinuationForTurn();
    if (activeBigPrompt) activeBigPrompt.continuation = note;
    if (stagedPromptContext !== activeBigPrompt) stagedPromptContext.continuation = note;
  };
  // Keep the recorded plan honest as files land and across resumes: a
  // step that starts with the exact landed path is done, so the next step
  // and the continuation note always point at the next unfinished module
  // instead of asking the model to rewrite files already on disk.
  const markPlanStepsDoneForFiles = (paths = []) => {
    if (!planSteps.length) return;
    const landed = new Set([...paths].map((p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean));
    if (!landed.size) return;
    let touched = false;
    const next = planSteps.map((step) => {
      if (step.done || step.blocked) return step;
      const match = /^(?:Write|Step\s+\d+\/\d+)\s+([^\s:]+)/i.exec(String(step.text ?? ''));
      const file = match?.[1]?.replace(/^\.\//, '');
      if (file && landed.has(file)) { touched = true; return { ...step, done: true }; }
      return step;
    });
    if (!touched) return;
    planSteps = next;
    const doneByText = new Map(planSteps.map((s) => [s.text, s.done]));
    if (todoItems.length) {
      todoItems = todoItems.map((t) => (t.status !== 'completed' && doneByText.get(t.content) ? { ...t, status: 'completed' } : t));
      agent._turnTodos = todoItems;
    }
    metrics.summaryPlan = planRecord(planSteps);
    metrics.plan = planRecord(planSteps);
  };
  // Reconcile restored/checkpointed plans with durable landed files at start.
  markPlanStepsDoneForFiles((activeBuildState?.landed || []).map((m) => m?.path).filter(Boolean));
  // Push the next missing deliverable's exact spec and required exports into
  // the conversation before the model call. The keyless route queues every
  // model call for minutes, so spending one call to ask for a section the
  // harness already holds wastes a large part of each chunk.
  const researchKitInjectNextSpec = () => {
    if (!researchKitPrompt()) return;
    const target = researchKitNextTarget();
    if (!target.file || !researchKitSpecLines[target.file]) return;
    let stamp = '';
    try { stamp = String(statSync(path.join(root, target.file)).mtimeMs); } catch { /* missing file */ }
    const key = `${target.file}|${target.problem || ''}|${stamp}`;
    if (researchKitInjectedKey === key) return;
    const lines = researchKitSpecLines[target.file];
    let spec = '';
    try {
      const text = readFileSync(path.join(root, stagedPromptContext.path), 'utf8');
      spec = text.split(/\r?\n/).slice(lines[0] - 1, lines[1]).join('\n');
    } catch { return; }
    if (!spec.trim()) return;
    researchKitInjectedKey = key;
    researchKitReads.set(target.file, 2);
    if (target.problem) {
      try { researchKitProblemShown.set(target.file, `${target.problem}|${statSync(path.join(root, target.file)).mtimeMs}`); } catch { /* missing file */ }
    }
    const requiredExports = (RESEARCH_KIT_MODULE_EXPORTS[target.file] || []).join(', ');
    const exists = existsSync(path.join(root, target.file));
    const focusText = `[RESEARCH_KIT_NEXT_SPEC] Next required file: ${target.file}. Write it at the workspace-relative path ${target.file} (never an absolute path or a path with tmp/ in it). Required exports: ${requiredExports || 'exactly those in the spec'}. ${target.problem ? `Current per-file check failure: ${target.problem}. Fix it now.` : `Write ${target.file} now.`} ${exists ? 'The file already exists: use edit_file for a targeted fix, or rewrite it completely with write_file as a full compact module of at least 20 lines (never a short stub); append_file extends it.' : 'Use write_file for the new file, under ~1200 chars with no comments; use append_file for any rest.'} Keep exact export names from the spec.\n--- spec lines ${lines[0]}-${lines[1]} ---\n${spec}\n--- end spec ---`;
    if (activeBigPrompt || stagedPromptContext?.reference) {
      if (stagedPromptContext) stagedPromptContext.focus = focusText;
      if (activeBigPrompt) activeBigPrompt.focus = focusText;
    } else {
      messages.push({ role: 'user', content: focusText });
    }
    if (!cleanScreen) console.log(C.dim(`  [kit] Injected ${target.file} spec lines ${lines[0]}-${lines[1]} before the model call.`));
  };
  // Better first-step planning from the staged outline: a huge contract
  // prompt starts with a concrete plan naming the exact deliverables,
  // the needed source sections and the final script/check step. It only
  // fills an empty plan, so a resumed/model-authored plan always wins.
  const initialDeliverables = stagedPromptContext?.deliverables?.length
    ? stagedPromptContext.deliverables
    : (bigPlan?.order || []);
  // A long durable build plan (20+ modules) is the checklist: do not add
  // outline compile/run/check steps that are not in build-state.json, or the
  // plan count drifts from the landed count (79/79 must read 79 of 79).
  const _savedLandedPaths = new Set((activeBuildState?.landed || []).map((m) => m.path));
  const buildStateDrivesPlan = Boolean(activeBuildState?.plan?.length) && !chatIntent.chat &&
    (activeBuildState.plan.length >= 20 ||
      (namedDurableOnly && activeBuildState.plan.length >= 4) ||
      (activeBuildState.plan.length >= 2 && activeBuildState.plan.every((p) => _savedLandedPaths.has(p))));
  if (buildStateDrivesPlan) {
    const landedPaths = _savedLandedPaths;
    planSteps = activeBuildState.plan.map((file) => ({ text: `Write ${file}`, done: landedPaths.has(file) }));
    todoItems = planSteps.map((s) => ({ content: s.text, status: s.done ? 'completed' : 'pending' }));
    agent._turnTodos = todoItems;
    metrics.summaryPlan = planRecord(planSteps);
    metrics.plan = planRecord(planSteps);
    metrics.priorLandedFiles = [...landedPaths];
    metrics.buildStatePlan = activeBuildState.plan.length;
  } else if (activeBuildState?.plan?.length >= 4 && !chatIntent.chat) {
    // Keep the durable plan visible to completion checks and auto-continue
    // even when a custom todo board drives the plan list.
    metrics.buildStatePlan = activeBuildState.plan.length;
    metrics.priorLandedFiles = activeBuildState.landed.map((m) => m.path);
    if (!(Array.isArray(metrics.deliverables) && metrics.deliverables.length)) {
      metrics.deliverables = activeBuildState.plan.slice(0, 200);
    }
  }
  if (!buildStateDrivesPlan && !todoItems.length && !planSteps.length && !chatIntent.chat && !resumedContinuation &&
      (stagedPromptContext || bigPlan?.order?.length) &&
      (hasDeliverableContract(originalRequest) || initialDeliverables.length)) {
    const plan = outlineFirstStepPlan(originalRequest, stagedPromptContext?.sections || [], originalRequest.split('\n'), initialDeliverables);
    if (plan.length) {
      planSteps = plan.map((text) => ({ text, done: false }));
      todoItems = plan.map((content) => ({ content, status: 'pending' }));
      agent._turnTodos = todoItems;
      metrics.summaryPlan = planRecord(planSteps);
      if (thinkingNotes) {
        try {
          const refreshed = buildThinkingNotes({
            prompt: originalRequest,
            checkCommand: agent.verify?.command || null,
            outputFile: progress.outputFile || null,
            staged: stagedPromptContext,
            planSteps: planSteps.map((s) => ({ ...s, check: undefined })),
            existing: thinkingNotes,
          });
          thinkingNotes.steps = refreshed.steps.map((s) => ({ ...s, done: false, checkPassed: false }));
          if (!thinkingNotesRestored && root) await writeThinkingNotes(root, thinkingNotes).catch(() => null);
        } catch { /* notes refresh is best effort */ }
      }
    }
  }
  // Flagship planner (Claude-level loop): heavy multi-file work with
  // no plan yet may buy ONE plan from the idle 100B+ flagship; the
  // workhorse still drives every step. Gate lives in the callback
  // (idle eta, no manual pin, no Venice); any miss keeps harness plan.
  if (!buildStateDrivesPlan && !todoItems.length && !planSteps.length && !chatIntent.chat &&
      !resumedContinuation && !agent.isSubagent && typeof agent.flagshipPlan === 'function' &&
      shouldPlanWithFlagship({ prompt: originalRequest, routeClass: classifyTaskRoute(originalRequest)?.routeClass })) {
    try {
      const steps = await agent.flagshipPlan({ prompt: originalRequest });
      if (Array.isArray(steps) && steps.length) {
        planSteps = steps.map((x) => ({ text: x.step, done: false }));
        todoItems = steps.map((x) => ({ content: x.step, status: 'pending' }));
        agent._turnTodos = todoItems;
        metrics.summaryPlan = planRecord(planSteps);
        metrics.flagshipPlan = { used: true, steps: steps.length };
        appendUserNote('[Plan] ' + steps.map((x, i) => `${i + 1}. ${x.step}${x.files?.length ? ` (${x.files.join(', ')})` : ''}`).join(' '));
      }
    } catch { /* harness plan stands */ }
  }
  // Reconcile the seeded plan with any modules already on disk from a
  // previous run/route switch, so step one is the next missing file.
  markPlanStepsDoneForFiles((activeBuildState?.landed || []).map((m) => m?.path).filter(Boolean));
  // Files that already landed in earlier chunks count as done in the
  // restored plan/todos. Without this the model saw 0/13 done on every
  // resume and rewrote package.json instead of the next missing module
  // (live 2026-12-20 attempt 08: three wasted package rewrites).
  if (researchKitPrompt() && !chatIntent.chat) {
    const fileLanded = (file) => {
      if (file === 'research.md') return existsSync(path.join(root, 'research.md'));
      if (file === 'package.json') return researchKitPackageOk();
      try {
        const abs = path.join(root, file);
        return existsSync(abs) && readFileSync(abs, 'utf8').trim().length > 0 && !researchKitFileProblem(file);
      } catch { return false; }
    };
    const stepLanded = (text) => {
      const m = /^Step\s+(\d+)\/10\s+([^:]+):/.exec(String(text || ''));
      return Boolean(m && fileLanded(m[2].trim()));
    };
    planSteps = planSteps.map((s) => (stepLanded(s.text) ? { ...s, done: true } : s));
    todoItems = todoItems.map((t) => (stepLanded(t.content) ? { ...t, status: 'completed' } : t));
    if (todoItems.length) {
      agent._turnTodos = todoItems;
      metrics.summaryPlan = planRecord(planSteps);
    }
  }
  let finishCheckTries = 0;
  let moneyReportNudges = 0;
  let repeatHeldThisStep = false;
  let repeatHeldTargets = [];
  let stepWrittenPaths = new Set();
  // Varied path guesses (lib/repeat-guard.mjs PathMissTracker): the
  // repeat guard only sees the same target; this counts every
  // read/write miss, coalesces the screen to one narration line per
  // streak, escalates at 3/6 in a row, and records each miss once
  // in metrics.pathMisses for the end-of-task report.
  const pathMisses = new PathMissTracker();
  // A spelling/path repair inside the tool layer must face the same
  // excluded-path and deny rules as the path as sent.
  const guardPathFor = (call, p) =>
    excludedPathReason(agent.projectConfig, { name: call.name, args: { path: p } }) ||
    (() => {
      const verdict = evaluatePermission({
        mode: activePermissionMode, allow: activeAllow, deny: activeDeny,
        toolRules, name: call.name, args: { ...call.args, path: p }, isTTY,
      });
      return verdict.decision === 'deny' ? verdict.reason : null;
    })();
  // The user's own hook commands (.termux-code/hooks.json); {} when there are none.
  const hooks = agent.hooks ?? (await loadHooks(root));
  const hookPromptRunner = typeof agent.promptRunner === 'function' ? agent.promptRunner : null;
  const hookWarn = (msg) => { if (msg && !cleanScreen) console.log(C.amber('  [hook] ' + msg)); };
  let emptyRetries = 0;
  let truncations = 0;
  // Adaptive write chunk per route: clean landings grow x1.3 toward 3200,
  // truncation halves toward 700, sick/slow routes stay low.
  let adaptiveState = { chunk: 2000, cleanStreak: 0, cooldown: 0 };
  const adaptChunk = (event = {}) => {
    const eta = Number(model?.eta);
    const healthScore = typeof model?.health?.score === 'number' ? model.health.score
      : typeof model?.health === 'number' ? model.health : undefined;
    adaptiveState = adaptiveChunk(adaptiveState, {
      ...event,
      ...(Number.isFinite(eta) ? { etaSeconds: eta } : {}),
      ...(healthScore !== undefined ? { health: healthScore } : {}),
    });
    agent.chunkChars = adaptiveState.chunk;
    metrics.adaptiveChunk = adaptiveState.chunk;
    return adaptiveState;
  };
  agent.chunkChars = adaptiveState.chunk;
  let loopWarned = false;
  let promptRedirectPending = '';
  let promptRedirectGraceUsed = false;
  // Stop hooks may veto finishing; two vetoes is the cap so a broken hook
  // cannot keep the turn alive forever.
  let stopHookBlocks = 0;
  const stopHookLimit = Math.max(1, Number.isFinite(Number(agent.stopHookMaxBlocks)) ? Number(agent.stopHookMaxBlocks) : 2);
  // Quality controls for real multi-step work. Only active when the caller
  // (the CLI/bench, not the scripted benchmark harnesses) asks for them.
  let planGateUsed = false;
  let pendingPlanNote = '';
  let retryNudges = 0;
  let designQuestionNudges = 0;
  let verifyNudged = false;
  let parallelNoteUsed = false;
  let researchCapNoteUsed = false;
  let researchEscalationUsed = false;
  let singleReadStreak = 0;
  // Consecutive steps that changed nothing after a check had already
  // passed. Live 2026-12-10 the T7 run passed its tests, then re-read
  // files six times and theorized about a counter reset until the
  // 1500s budget died. The streak used to count read-only calls only,
  // so re-running the passing check or ticking todos reset it and the
  // model could grind past done; now any step with no file change
  // counts, and a write resets it (lib/natural-stop.mjs).
  let postCheckStreak = 0;
  let doneNudged = false;
  let doneEscalated = false;
  // Tool steps since the last file write on a coding task. Varied
  // exploration evades the identical-call loop detector and the
  // research cap only counts web calls, so a drifting model could
  // burn the whole budget writing nothing (lib/natural-stop.mjs).
  let noWriteStreak = 0;
  let noWriteNudged = false;
  let noWriteEscalated = false;
  // One finish-nudge budget across every finish gate: each gate is
  // bounded alone, but stacked they chained into ~17 extra provider
  // calls on a single finish. When the budget is spent, the gate
  // that wanted to nudge concludes with its own stop reason instead.
  const finishBudget = createFinishNudgeBudget();
  let finishBudgetNoteUsed = false;
  const claimSpecNudge = (gate = 'spec') => finishBudget.claimSpec(gate);
  const claimFinishNudge = (gate = 'general') => {
    if (finishBudget.claim(gate)) return true;
    if (!finishBudgetNoteUsed && finishBudget.used >= finishBudget.max) {
      finishBudgetNoteUsed = true;
      if (!cleanScreen) console.log(C.dim(`  [workflow] Finish-nudge budget spent (${MAX_FINISH_NUDGES}); concluding with the gates as they stand.`));
    }
    return false;
  };
  // Repeated identical failing check with no edit between runs: the
  // interleaved case (test, read, test, read) the identical-call
  // loop detector cannot see.
  let failureRepeat = null;
  let failureRepeatNudged = false;
  // Last failing check facts for focused recovery and the no-diff guard.
  let lastTestFailure = null;
  // Bounded failing-check budget (live battery 2026-12-18 case 7):
  // varied failing commands and writes between runs evaded the
  // identical-failure guard, so an impossible assertion thrashed
  // through Jest installs and unknown tools until the external
  // timeout. Count every failing check run and every repair write
  // after the first failure, whatever shape they take.
  let failingCheckRuns = 0;
  let writesAfterFirstFailure = 0;
  let unknownToolCalls = 0;
  // Deliverables read back after landing (case 6: output.txt read
  // back with the pinned content is the check for a .txt file).
  const readbackFiles = new Set();
  let wroteSinceFailure = false;
  // The todo finish gate judges this turn's work, not a list inherited
  // from an earlier task: a fresh plain-chat turn after a run that
  // left items open used to die todos_open with no answer at all.
  // Coding turns, resumed continuations and turns that wrote the list
  // themselves are gated as before.
  const openTodoGate = () => (todoTouchedThisTurn || progress.coding || resumedContinuation)
    ? todoFinishGate(todoItems)
    : null;
  // Research deliverable (lib/stage-flow.mjs): verification is the
  // research gate against fetched sources. Local checks, syntax and
  // side verify scripts never verify research accuracy, and the
  // finish gates below must not force them (or loop auto-continue
  // on them) before the research gate has judged the file.
  const researchTaskNow = () => isResearchDeliverable(flow);
  const researchOnlyNow = () => researchOnlyChanges(flow, [...changed]);
  // One verified-done judgement for every shortcut ending (grind
  // stops, provider outage, provider wait limit): a passing check
  // plus changed files is not done while the named output file is
  // unwritten, plan steps are open, or failed project checks are
  // still pending. Each shortcut used to re-derive a weaker version
  // inline, so the weakest one decided what "Done" meant.
  const verifiedDoneNow = (allowOpenTodos = false) => {
    // A side script / local check passing is not research verified:
    // only the research gate against fetched sources concludes a
    // research deliverable, however the turn ends.
    if (researchTaskNow() && !metrics.researchVerified) return false;
    const resumedAllLanded = Boolean(activeBuildState && !activeBuildState.next &&
      activeBuildState.plan?.length >= 20 &&
      activeBuildState.landed.length >= activeBuildState.plan.length);
    return verifiedDone({
    observedCheck,
    verification: metrics.verification,
    changedSize: changed.size > 0 ? changed.size : (resumedAllLanded ? activeBuildState.landed.length : 0),
    blocked: progress.blocked,
    outputFile: progress.outputFile,
    outputWritten: progress.outputWritten,
    outputReadback: Boolean(progress.outputFile &&
      flow.evidence.inspected.some((v) => String(v).includes(progress.outputFile))),
    // planSteps mirrors the todo list; allowOpenTodos is only for the
    // post-check stop where escalation already happened (see below).
    planOpen: !allowOpenTodos && planSteps.some((step) => !step.done || step.blocked),
    pendingChecks: researchOnlyNow() ? 0 : pendingProjectChecks.size,
    });
  };
  // Honest verified conclusion for grind stops (step budget, repeated
  // failures, repeated call, wall-clock budget) that land after the
  // work already verified: the sibling of the Dec 12 provider-death
  // fix. Open todo parts block it: a passing check proves the part
  // that was checked, not every part of a complex task.
  // Spec deficiencies right now, from the files as they stand.
  const currentSpecDeficiencies = async () => {
    if (!root || researchOnlyNow()) return [];
    const contentsByFile = {};
    for (const f of changed) {
      try { contentsByFile[f] = await fs.readFile(path.join(root, f), 'utf8'); } catch { /* deleted/binary */ }
    }
    const out = changed.size
      ? specDeficiencies(originalRequest, [...changed], contentsByFile, (f) => root && existsSync(path.join(root, f)), { baseDir: stagedPromptContext?.baseDir || '' })
      : [];
    // Big-build finish gate (false-finish 2026-12-18): named
    // deliverables on disk, line target, no stubs, and a passed
    // check covering ALL named test files. A single test file
    // passing concluded a 148/1000-line build verified with
    // cli.mjs + README missing; these deficiencies block every
    // verified conclusion and feed the auto-continue nudges.
    if (bigBuild.needed) {
      const contextDeliverables = Array.isArray(stagedPromptContext?.deliverables)
        ? stagedPromptContext.deliverables.map((f) => String(f).replace(/^\.\//, '')).filter(Boolean)
        : [];
      const finishDeliverables = contextDeliverables.length
        ? contextDeliverables
        : [...new Set([...creationNamedFiles(originalRequest), ...(bigPlan?.order || [])])];
      const stats = {};
      for (const f of finishDeliverables) {
        try {
          const text = await fs.readFile(path.join(root, f), 'utf8');
          stats[f] = { exists: true, lines: countLines(text), text };
        } catch { stats[f] = { exists: false, lines: 0, text: '' }; }
      }
      const passedChecks = (metrics.summaryChecks || [])
        .filter((c) => c.status === 'passed').map((c) => c.command);
      out.push(...bigBuildFinishDeficiencies(originalRequest, {
        stats, passedChecks,
        ...(contextDeliverables.length ? { deliverables: contextDeliverables } : {}),
      }));
    }
    // Protected-test coverage (impossible3 2026-12-18): a substitute
    // runner passing is not the protected test passing. The passed
    // check must cover the named protected test file itself.
    if (testsProtected(originalRequest)) {
      const protectedTests = specFiles(originalRequest).filter((f) => isTestPath(f));
      if (protectedTests.length) {
        const passedChecks = (metrics.summaryChecks || [])
          .filter((c) => c.status === 'passed').map((c) => c.command);
        if (!passedChecks.some((cmd) => checkCoversTestFiles(cmd, protectedTests))) {
          out.push(`protected test not passing: no passed check covers ${protectedTests.join(', ')} itself (a substitute runner or wrapper passing does not count; run node --test ${protectedTests[0]} or report honestly that the protected assertion cannot pass)`);
        }
      }
    }
    return [...new Set(out)];
  };
  // Evidence for the line-by-line request self-check. Only observed things
  // count: changed files on disk, passed/failed checks, fetched pages. The
  // model's final prose is never proof.
  const buildRequestEvidence = async (answer = '') => {
    const contentsByFile = {};
    if (root) {
      for (const f of changed) {
        try { contentsByFile[f] = await fs.readFile(path.join(root, f), 'utf8'); } catch { /* deleted/binary */ }
      }
    }
    const checks = (metrics.summaryChecks || [])
      .filter((c) => c && typeof c.command === 'string' && c.command.trim() &&
        !/^grounding check\b/i.test(c.command))
      .map((c) => ({ command: c.command, status: c.status || 'not_run', output: c.output || '' }));
    if (observedCheck === 'passed' && observedCheckCommand) checks.push({ command: observedCheckCommand, status: 'passed' });
    else if (observedCheck === 'failed' && observedCheckCommand) checks.push({ command: observedCheckCommand, status: 'failed' });
    if (metrics.verification === 'passed' && agent.verify?.command) checks.push({ command: agent.verify.command, status: 'passed' });
    else if (metrics.verification === 'failed' && agent.verify?.command) checks.push({ command: agent.verify.command, status: 'failed' });
    // A long requirements-document task has no runnable test: the observed
    // deterministic finish check (every REQ ID/title in DELIVERABLES.md and
    // STATUS.md reviewed) is its real passing check. Without the record the
    // request self-check marks every requirement line "no passing check".
    if (root && requirementsTaskRequested(originalRequest)) {
      const req = await checkRequirementsFinish(root, originalRequest).catch(() => null);
      if (req?.hasRealContent) {
        const cmd = 'requirements finish check (DELIVERABLES.md, STATUS.md)';
        if (!checks.some((c) => c.command === cmd && c.status === 'passed')) {
          checks.push({ command: cmd, status: 'passed', output: `${req.entries.length} requirement IDs and titles verified; STATUS.md lists all IDs and says reviewed` });
        }
      }
    }
    const pages = [...new Set([
      ...(flow.fetchedUrls || []),
      ...((flow.fetchedSources || []).map((s) => s?.url).filter(Boolean)),
    ].map(String).filter(Boolean))];
    const auditFiles = [];
    const isAuditRequest = /\b(?:inspect|audit|review|report|flag)\b/i.test(originalRequest) &&
      /\b(?:process(?:es)?|cron|network|connection|suspicious|unusual|high[- ]cpu|unknown)\b/i.test(originalRequest);
    if (root && isAuditRequest) {
      const scanAudit = async (dir, rel, depth) => {
        if (depth > 2 || auditFiles.length >= 20) return;
        let entries = [];
        try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
          if (auditFiles.length >= 20) return;
          if (ent.isDirectory()) {
            if (ent.name === '.termux-code' || ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
            await scanAudit(path.join(dir, ent.name), rel ? `${rel}/${ent.name}` : ent.name, depth + 1);
          } else if (ent.isFile() && /(?:^|\/)(?:snapshots?|fixtures?)(?:\/|$)/i.test(rel ? `${rel}/${ent.name}` : ent.name)) {
            auditFiles.push(rel ? `${rel}/${ent.name}` : ent.name);
          }
        }
      };
      await scanAudit(path.join(root, 'snapshots'), 'snapshots', 0).catch(() => {});
      if (!auditFiles.length) {
        let top = [];
        try { top = await fs.readdir(root, { withFileTypes: true }); } catch { /* none */ }
        for (const ent of top) {
          if (ent.isFile() && /(?:^|\/)(?:ps|crontab|sockets|processes)\.txt$/i.test(ent.name)) auditFiles.push(ent.name);
        }
      }
    }
    const sourceFiles = [];
    if (root) {
      const skipDirs = new Set(['node_modules', '.git', '.termux-code', 'test', 'tests', '__tests__', 'coverage', 'dist', 'build', '.cache']);
      const exts = /\.(?:mjs|cjs|js|ts|tsx|jsx|py|go|rs|java|rb|php|c|cc|cpp|h)$/i;
      const walk = async (dir, rel, depth) => {
        if (depth > 3 || sourceFiles.length >= 300) return;
        let entries = [];
        try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
          if (sourceFiles.length >= 300) return;
          if (ent.isDirectory()) {
            if (skipDirs.has(ent.name) || ent.name.startsWith('.')) continue;
            await walk(path.join(dir, ent.name), rel ? `${rel}/${ent.name}` : ent.name, depth + 1);
          } else if (ent.isFile() && exts.test(ent.name)) {
            sourceFiles.push(rel ? `${rel}/${ent.name}` : ent.name);
          }
        }
      };
      await walk(root, '', 0);
    }
    return {
      changed: [...changed],
      contentsByFile,
      checks,
      pages,
      sourceFiles,
      auditFiles,
      readContents: Object.fromEntries(readContents),
      restoredFiles: [...restoredFiles],
      exists: (f) => { try { return Boolean(root && existsSync(path.join(root, f))); } catch { return false; } },
      outputFile: progress.outputFile || null,
      outputWritten: progress.outputWritten === true,
      answer,
      inspected: progress.inspected === true || pages.length > 0 ||
        (flow.evidence?.inspected?.length ?? 0) > 0 || metrics.toolResults > 0,
      assumptions: thinkingNotes?.assumed || [],
    };
  };
  const runSelfCheck = async (answer = '') => {
    if (!thinkingNotes || !root || chatIntent.chat || progress.recon || researchOnlyNow()) {
      return { ok: true, skipped: true, lines: [], unmet: [], tested: [], assumed: [], summary: { total: 0, proven: 0, unmet: 0 } };
    }
    // Only judge observed implementation, check or page work. A read-only
    // audit still needs the checklist gate when files were inspected.
    const auditNeedsCheck = /\b(?:inspect|audit|review|report|flag)\b/i.test(originalRequest) &&
      /\b(?:process(?:es)?|cron|network|connection|suspicious|unusual|high[- ]cpu|unknown)\b/i.test(originalRequest) &&
      (readContents.size > 0 || seenReads.size > 0 || metrics.toolResults > 0 || progress.inspected === true);
    if (!auditNeedsCheck && !(changed.size || (metrics.summaryChecks || []).length || progress.outputWritten ||
        (flow.fetchedUrls || []).length || (flow.fetchedSources || []).length)) {
      return { ok: true, skipped: true, lines: [], unmet: [], tested: [], assumed: [], summary: { total: 0, proven: 0, unmet: 0 } };
    }
    // A failed check already has its own bounded ending (verification_failed
    // / repeated_failures). Do not mask it with a self-check ending when no
    // check has passed.
    const summaryChecksNow = (metrics.summaryChecks || [])
      .filter((c) => c && !/^grounding check\b/i.test(String(c.command || '')));
    const anyPassedNow = summaryChecksNow.some((c) => c.status === 'passed') || observedCheck === 'passed' || metrics.verification === 'passed';
    const failedNow = observedCheck === 'failed' || metrics.verification === 'failed' ||
      summaryChecksNow.some((c) => c.status === 'failed');
    if (failedNow && !anyPassedNow) {
      return { ok: true, skipped: true, lines: [], unmet: [], tested: [], assumed: [], summary: { total: 0, proven: 0, unmet: 0 } };
    }
    // A staled check with auto-verify enabled is resolved by the verify stage
    // below (it reruns the exact check). Do not pre-empt that rerun with a
    // self-check defeat; the verify stage still owns failed or blocked checks.
    if (!anyPassedNow && agent.verify?.enabled && agent.verify?.command &&
        !progress.blocked && !failedNow) {
      return { ok: true, skipped: true, lines: [], unmet: [], tested: [], assumed: [], summary: { total: 0, proven: 0, unmet: 0 } };
    }
    const evidence = await buildRequestEvidence(answer);
    const base = evaluateRequestLines(originalRequest, evidence);
    const checklist = evaluateAnswerChecklist(originalRequest, evidence);
    const checklistUnmet = checklist.filter((c) => !c.ok).map((c) => ({
      line: 'requirement', text: c.text, reason: c.reason || 'not checked', kind: 'checklist', id: c.id,
    }));
    const unmet = [...base.unmet, ...checklistUnmet];
    const result = {
      ...base,
      ok: unmet.length === 0,
      unmet,
      unmetText: formatUnmetLines(unmet),
      checklist,
      summary: {
        total: base.summary.total + checklist.length,
        proven: base.summary.proven + checklist.filter((c) => c.ok).length,
        unmet: unmet.length,
      },
    };
    lastSelfCheck = result;
    metrics.requestSelfCheck = {
      ok: result.ok,
      summary: result.summary,
      unmet: result.unmet.map((u) => ({ line: u.line, text: u.text, reason: u.reason })),
      checklist,
      tested: result.tested,
      assumed: result.assumed,
    };
    metrics.tested = result.tested;
    metrics.assumed = result.assumed;
    thinkingNotes = applySelfCheckToNotes(thinkingNotes, result);
    await writeThinkingNotes(root, thinkingNotes).catch(() => null);
    return result;
  };
  // Remaining finish gaps for honest stops that never reach the
  // finish gates (provider death after a loop trip / research gate
  // failure): the report's Not done yet must name them, not a
  // generic provider line alone.
  const noteRemainingFinishGaps = async () => {
    try {
      const gaps = await currentSpecDeficiencies();
      if (researchTaskNow() && root && progress.outputFile) {
        const check = await checkOutputCitations(root, progress.outputFile, flow);
        if (check && typeof check.text === 'string' && check.text.trim()) {
          const fetched = flow.fetchedSources?.length ? flow.fetchedSources
            : (flow.fetchedUrls || []).map((url) => ({ url, text: '' }));
          const analysis = analyzeResearch(check.text, { fetched });
          gaps.push(...analysis.issues.map((i) => `${progress.outputFile} not verified: ${i.detail}`));
        } else {
          gaps.push(`${progress.outputFile} was never saved with verified, cited research`);
        }
      }
      if (loopBreaker.trips > 0) {
        gaps.push(`loop breaker tripped ${loopBreaker.totalTrips} time(s) this turn; the repeated approach did not finish the task`);
      }
      if (gaps.length) metrics.remainingDeliverables = [...new Set([...(metrics.remainingDeliverables || []), ...gaps])];
    } catch { /* report enrichment only; the stop itself stands */ }
  };
  const concludeVerifiedIfDone = async (why, { allowOpenTodos = false, trustHarnessVerify = false } = {}) => {
    const finishGatePrompt = Boolean(root && !agent.isSubagent && !chatIntent.chat &&
      hasFinishContract(originalRequest, stagedPromptContext));
    const verifiedNow = verifiedDoneNow(allowOpenTodos);
    let finishGate = null;
    // Huge-prompt deliverables may have no project test to pass: the
    // deterministic finish check is the completion gate for those prompts.
    if (!verifiedNow && !finishGatePrompt) return null;
    if (openTodoGate() && !allowOpenTodos && !finishGatePrompt) return null;
    // A passing check is not spec coverage: live 2026-12-16 ca-build
    // finished verified here with UUID ids and complete-instead-of-
    // done, bypassing every finish spec gate. Open deficiencies mean
    // not done; callers stop incomplete or nudge instead.
    if (!finishGatePrompt && !trustHarnessVerify) {
      const deficiencies = await currentSpecDeficiencies();
      if (deficiencies.length) {
        if (!cleanScreen) console.log(C.amber(`  [spec] Check passed but spec gaps remain (${deficiencies.join('; ')}); not concluding verified.`));
        return null;
      }
    }
    if (root && !agent.isSubagent && !chatIntent.chat &&
        hasFinishContract(originalRequest, stagedPromptContext)) {
      await syncDocsNow();
      const gate = await checkFinishDeliverables(root, originalRequest, {
        changed: [...changed], promptContext: stagedPromptContext || null,
        baseline: initialWorkspaceBaseline,
      });
      metrics.finishCheck = { ok: gate.ok, deliverables: gate.deliverables, checkedFiles: gate.checkedFiles, issueCount: gate.issues.length };
      if (!gate.ok || (!gate.deliverables.length && (stagedPromptContext || /DELIVERABLE:/i.test(originalRequest)))) {
        const why = gate.issues[0]?.message || (!gate.deliverables.length ? 'no deliverable contract found in the request' : 'finish check failed');
        if (!cleanScreen) console.log(C.amber(`  [finish-check] Check passed but deterministic deliverable check failed (${why}); not concluding verified.`));
        return null;
      }
      if (gate.ok && requirementsTaskRequested(originalRequest)) {
        recordSummaryCheck(metrics.summaryChecks, 'requirements finish check (DELIVERABLES.md, STATUS.md)', 'passed');
      }
      // The deterministic check that decided the pass is the one recorded.
      const provesNow = gate.ok && gate.checkedFiles.length > 0 && (
        gate.deterministicProves === true ||
        (gate.scriptRuns || []).some((r) => r && r.ok !== false) ||
        /SUCCESS CHECK:/i.test(originalRequest));
      if (provesNow) {
        if (observedCheck !== 'passed' && metrics.verification !== 'passed') {
          observedCheck = 'passed';
          observedCheckCommand = 'deterministic finish check';
          metrics.observedCheck = 'passed';
          metrics.verification = 'passed';
          delete metrics.unverified;
        }
        recordSummaryCheck(metrics.summaryChecks, 'deterministic finish check', 'passed');
      }
      finishGate = gate;
    }
    // A passed simulation never counts as the real transaction. Do not
    // conclude verified while the real transaction test is still missing.
    if (realTxRequired) {
      const blocked = blockRealTxFinish();
      if (blocked) return null;
    }
    // Refuse a verified conclusion while any original request line is unmet
    // or unproven. The numbered list is printed, never a success summary.
    // Narrow fix + harness re-ran tests green is the verdict: the
    // self-check re-litigating todo/plan lines here is what kept
    // multifile-bug running to timeout after the fix landed and
    // tests passed (bench 2026-12-23, 15 model calls, exit 143).
    if (thinkingNotes && root && !trustHarnessVerify) {
      const sc = await runSelfCheck('');
      if (!sc.skipped && !sc.ok) {
        if (!cleanScreen) console.log(C.amber(`  [self-check] ${sc.unmet.length} request line(s) unmet or unproven; refusing a verified conclusion.`));
        console.log(sc.unmetText);
        return null;
      }
    }
    const summary = finishGate && !verifiedNow
      ? `Done. Deterministic finish checks passed for: ${(finishGate.deliverables || []).join(', ') || [...changed].join(', ')}.`
      : `Done. A project check passed after the last edit. Changed: ${[...changed].join(', ')}.`;
    delete metrics.unverified;
    metrics.verification = 'passed';
    metrics.stopReason = 'verified_answer';
    // A hand-written big build has no generated-suite finish; record the
    // verified phase here so the saved state ends at 79/79, next verified.
    if (activeBuildState?.plan?.length || bigPlan?.order?.length) {
      await persistBuildState({ phase: 'verified' });
    }
    if (!cleanScreen) console.log(C.dim(`  [verify] Check already passed; finishing verified ${why}.`));
    printAnswer(summary);
    if (agent.checkpoint) {
      try { await agent.checkpoint(); }
      catch { if (!cleanScreen) console.log(C.amber('  [session] Checkpoint failed; recent progress may not be saved.')); }
    }
    return summary;
  };
  // Generated feature-suite app: verify line/module target + tests + CLI/HTTP
  // smoke locally. On success record todo/report/state and return the short
  // final summary here, so a passing build exits 0 without one more model
  // reply. On failure keep the model in the loop to repair.
  let lastBuildVerifySig = null;
  attemptBuildFinish = async (why = 'build verification', { force = false } = {}) => {
    if (!root || chatIntent.chat || agent.isSubagent || researchOnlyNow()) return null;
    if (realTxRequired) {
      const rtx = currentRealTxState();
      const issue = realTxFinishIssue(rtx);
      if (issue) {
        console.log(C.amber(`  [real-tx] ${realTxBlockLine(rtx, issue)}`));
        return null;
      }
    }
    if (!generatedSuitePresent(root)) return null;
    if (metrics.buildVerifyRunning) return null;
    if (metrics.stopReason === 'verified_answer' && metrics.verification === 'passed') return null;
    const preStats = await collectBuildStats(root).catch(() => null);
    if (!preStats) return null;
    if (!force && lastBuildVerifySig === preStats.fingerprint) return null;
    lastBuildVerifySig = preStats.fingerprint;
    metrics.buildVerifyRunning = true;
    try {
      if (agent.verbose) console.log(C.dim(`  [verify] Build verification (${why}): running node --test and CLI+HTTP smoke for the generated app...`));
      const result = await verifyGeneratedBuild({
        root, prompt: originalRequest,
        targetLines: Number(specTargetLines) || null,
        // Verification runs inside the same wall-clock budget as the turn,
        // and reports `budget` honestly when the deadline lands mid-check.
        deadlineMs, now,
      });
      if (result.skipped) return null;
      metrics.buildVerification = result;
      if (!result.ok) {
        if (result.stage === 'budget') {
          metrics.stopReason = 'budget';
          metrics.budgetSpent = true;
          if (!cleanScreen) console.log(C.amber(`  [verify] ${result.error}.`));
          return null;
        }
        if (result.stage === 'tests') recordSummaryCheck(metrics.summaryChecks, 'node --test', 'failed');
        else if (result.stage === 'smoke') recordSummaryCheck(metrics.summaryChecks, 'build smoke', 'failed');
        if (!cleanScreen) console.log(C.amber(`  [verify] Build verification failed at ${result.stage}: ${result.error}`));
        await persistBuildState({ phase: 'generated' });
        return null;
      }
      for (const f of result.stats.files) {
        changed.add(f.path);
        (metrics.fileLines ||= {})[f.path] = { path: f.path, lines: f.lines };
        recordSummaryFile(metrics.summaryFiles, f.path, 'created', `${f.lines} lines`);
      }
      for (const check of result.checks) recordSummaryCheck(metrics.summaryChecks, check.command, 'passed');
      observedCheck = 'passed';
      observedCheckCommand = result.tests.command;
      metrics.observedCheck = 'passed';
      metrics.verification = 'passed';
      metrics.stopReason = 'verified_answer';
      delete metrics.unverified;
      const http = result.smoke?.http || {};
      const smokeLine = formatBuildSmokeLine(result);
      metrics.buildReportLines = [
        `Modules: ${result.stats.modules.length} source files, ${result.stats.sourceLines} source lines (wc -l src/*.mjs); tests: ${result.stats.testFiles.length} files, ${result.stats.testLines} lines; target: ${result.targets.targetLines ? `${result.targets.targetLines}+ lines` : 'none'} / ${result.targets.minModules}+ modules.`,
        `Tests: ${result.tests.command} — ${result.tests.passed} passed, ${result.tests.failed} failed (${result.tests.tests} total) in ${result.tests.durationMs}ms.`,
        `CLI smoke: ${smokeLine}`,
        `HTTP smoke: invoice totals subtotal${http.invoice?.subtotalCents} tax${http.invoice?.taxCents} total${http.invoice?.totalCents}; payment ${http.invoice?.paidCents} balance ${http.payment?.balanceDisplay}; dashboard sales${http.dashboard?.salesCents} tax${http.dashboard?.taxCents} balance${http.dashboard?.balanceCents}; integrity ${http.integrityOk ? 'ok' : 'FAIL'}; audit ${http.auditOk ? 'ok' : 'FAIL'}.`,
      ];
      const summary = `Done. Built ${result.app.title}: ${result.stats.modules.length} modules, ${result.stats.sourceLines} lines (wc -l); node --test passed (${result.tests.passed} tests, 0 failed); smoke passed: ${smokeLine}. Report: .termux-code/last-report.md`;
      const verifyTodos = [
        { content: `Run tests: node --test (${result.tests.passed} passed, 0 failed)`, status: 'completed' },
        { content: `Run build smoke: CLI + HTTP (invoice total ${result.smoke?.cli?.invoice?.totalCents ?? '?'} cents, payment balance ${result.smoke?.cli?.payment?.balanceDisplay ?? '?'})`, status: 'completed' },
        { content: 'Record build verification in the build report and finish', status: 'completed' },
      ];
      const completedExisting = todoItems.map((item) => ({ content: item.content, status: 'completed' }));
      todoItems = completedExisting.length
        ? [...completedExisting, ...verifyTodos]
        : [{ content: 'Author app-spec.json and expand generated modules', status: 'completed' }, ...verifyTodos];
      planSteps = todosToPlan(todoItems);
      metrics.summaryPlan = planRecord(planSteps);
      metrics.plan = planRecord(planSteps);
      agent._turnTodos = todoItems;
      if (typeof agent.onTodos === 'function') agent.onTodos(todoItems);
      if (!cleanScreen) console.log(C.dim(`  [todos] Marked ${todoItems.length} todo item(s) completed (tests + smoke verified).`));
      const verifiedState = await persistBuildState({
        phase: 'verified',
        plan: activeBuildState?.plan?.length ? activeBuildState.plan : result.stats.files.map((f) => f.path),
        landed: result.stats.files.map((f) => ({ path: f.path, lines: f.lines })),
        extraPaths: result.stats.files.map((f) => f.path),
        specAuthored: true,
      });
      metrics.buildVerificationSummary = summary;
      metrics.buildReportLines.push(`Build state: ${buildStateProgressLine(verifiedState)} (saved in .termux-code/build-state.json).`);
      try { await agent.checkpoint?.(); } catch { /* session checkpoint is best effort */ }
      printAnswer(summary);
      return summary;
    } finally {
      metrics.buildVerifyRunning = false;
    }
  };
  // Local-check reruns at finish (auto-approve): a check that already
  // ran through the tool gate may be rerun once against the final
  // state, but never past an explicit deny rule or a project command
  // block the owner set. Those are his rules, not a mode.
  const checkRerunAllowed = (command) => {
    if (!root || !command) return false;
    if (getToolRule(toolRules, 'run_tests') === 'deny' || getToolRule(toolRules, 'bash') === 'deny') return false;
    for (const name of ['run_tests', 'bash']) {
      const decision = evaluatePermission({
        mode: activePermissionMode, allow: activeAllow, deny: activeDeny,
        toolRules, name, args: { command }, isTTY,
      });
      if (decision.decision === 'deny') return false;
    }
    if (commandBlockReason(agent.projectConfig, { name: 'bash', args: { command } })) return false;
    return true; // auto-approve: a check rerun is a command like any other
  };
  // Run one check command, with the runner-problem fallbacks (pytest
  // missing, python absent) tried before calling it failed.
  const runCheckWithFallback = async (command) => {
    // Fresh definition snapshot: tamper gate plus the script behind
    // `npm run check`, so a silent-known tsc/eslint/prettier check
    // keeps exit-0 evidence while an echo check does not (444).
    const freshDefinition = /^(?:npm test|npm run (?:test|typecheck|check|lint|build)|make test)$/.test(command)
      ? await checkDefinitionSnapshot(root).catch(() => null) : null;
    if (freshDefinition && agent.verify?.definition
      && checkDefinitionTampered(agent.verify.definition, freshDefinition, originalRequest)) {
      return { command, output: 'exit 1\ncheck definition was rewritten during this turn; its pass does not verify', passed: false };
    }
    const scriptName = /^npm run (\w+)$/.exec(command)?.[1]
      || (command === 'npm test' ? 'test' : null);
    const checkScript = scriptName
      ? (freshDefinition?.scripts?.[scriptName] ?? agent.verify?.definition?.scripts?.[scriptName])
      : undefined;
    // Silent build wiring (444): snapshot artifact dirs before the
    // check and compare after, so a build that prints nothing but
    // rewrites dist/ verifies, and one that changes nothing does not.
    const buildish = /^(?:npm run build|make build)$/.test(command);
    const artifactsBefore = buildish && root
      ? await snapshotArtifacts(root).catch(() => null) : null;
    const output = await (agent.verifyRunner ?? runCommand)(command, root, agent.timeouts?.toolMs ?? VERIFY_TIMEOUT_MS).catch(() => '');
    const artifactChanged = artifactsBefore
      ? artifactsChanged(artifactsBefore, await snapshotArtifacts(root).catch(() => artifactsBefore))
      : false;
    // Exit 0 alone is not a pass (audit 443/444): summary runners
    // and build/make with no summary/artifact evidence and
    // skip-majority summaries read null/vacuous here and must not
    // verify. Syntax/existence evidence still counts for the
    // projects that only have it.
    const evidenceStatus = observedCheckStatus(command, output, { artifactChanged, checkScript });
    // Strict-evidence shapes must produce summary/artifact/count
    // evidence; an arbitrary owner-configured check (e.g.
    // `ls a.txt b.txt`) keeps exit-0 evidence, it is not a detected
    // fake-pass shape. Lint/typecheck stay silent-known.
    const strictEvidence = /^(?:npm test|npm run (?:test|check|build)|make (?:test|build)|node --test\b.*|npx (?:jest|vitest)\b.*|cargo test\b.*|go test\b.*|.*\bpytest\b.*|python3? \S+\.py\b.*)$/.test(command);
    if (exitCodeOf(output) === 0 && !isVacuousCheckOutput(output)
      && (['passed', 'syntax_only', 'existence_only'].includes(evidenceStatus)
        || (evidenceStatus === null && !strictEvidence))) {
      return { command, output, passed: true };
    }
    for (const fallback of verifyFallbackCommands(command, output, [...changed])) {
      if (agent.verbose) console.log(C.dim(`  [verify] \`${command}\` could not run here; trying fallback \`${fallback}\`.`));
      const fb = await (agent.verifyRunner ?? runCommand)(fallback, root, agent.timeouts?.toolMs ?? VERIFY_TIMEOUT_MS).catch(() => '');
      if (exitCodeOf(fb) === 0 && ['passed', 'syntax_only'].includes(observedCheckStatus(fallback, fb)) && !isVacuousCheckOutput(fb)) {
        recordSummaryCheck(metrics.summaryChecks, fallback, isSyntaxOnlyCommand(fallback) ? 'syntax_only' : 'passed');
        return { command: fallback, output: fb, passed: true };
      }
    }
    return { command, output, passed: false };
  };
  // The verify command was detected once at session start; a project
  // created during the session (paygate/config.py + st.py, live
  // 2026-12-16) left it null all session, so auto-verify never ran.
  // Re-detect against the changed files before any finish gate that
  // depends on it.
  // The durable plan can name a concrete local check (for example
  // `test -s hello.txt`). Use it as the fallback when no project check was
  // discovered, so a finished task with a passing file check is verified
  // instead of looping on "no local check was found".
  // Never let a generic existence check replace a content finish contract:
  // a prompt with DELIVERABLE/SUCCESS CHECK is judged by the deterministic
  // finish check (JSON/ID/test rules), not by `test -s` alone. Also only
  // use a planned shell check when the request itself asked for a shell
  // check (for example "bash tool" / "run:" / `wc -l`); a normal coding or
  // writing task must not gain an invented `test -s` gate that fights its
  // own workflow (scripted delete task, resumed poem task).
  const plannedVerifyCheck = () => {
    if (!root || agent.isSubagent || chatIntent.chat) return null;
    if (stagedPromptContext || /^\s*(?:DELIVERABLE|SUCCESS CHECK):/im.test(originalRequest)) return null;
    const askedForShellCheck = /\b(?:bash|sh|shell)\s+tool\b|\brun\s*:|(?:^|\s)(?:test\s+-[efsdrwx]|wc\s+-[lwc])\b/i.test(originalRequest);
    if (!askedForShellCheck) return null;
    return plannedLocalCheck(thinkingNotes) || null;
  };
  const refreshVerifyCommand = async ({ skipSyntaxEquivalent = false } = {}) => {
    const v = agent.verify;
    // Only under auto-approve: inventing a command in --ask mode would
    // just manufacture an approval prompt the user never configured.
    if (!v || v.enabled === false || v.command || !root || !changed.size) return;
    const detected = await detectVerifyCommand(root, [...changed]).catch(() => null) || plannedVerifyCheck();
    // Before the finish gates, a syntax-equivalent command
    // (node --check / sh -n / py_compile) is left to the syntax
    // pre-check, which covers every changed file at once and sends
    // failures back with the syntax message. The final verify section
    // refreshes without this skip, so auto-verify still runs the
    // obvious check when the stage gate did not fire.
    if (skipSyntaxEquivalent && /^(?:node --check|sh -n|python -m py_compile)\b/.test(detected || '')) return;
    if (detected) {
      v.command = detected;
                if (agent.verbose) console.log(C.dim(`  [verify] Local check for the changed files: ${detected}`));
    }
  };
  // Why a check cannot rerun automatically, in exact words for the
  // unverified record. Deny rules and plan mode still win; the reason
  // names which one, never a vague "blocked".
  const checkRerunBlockReason = (command) => {
    if (!command) return 'no check command was found for the changed files';
    if (agent.verify?.enabled === false) return 'automatic verification is off for this session (/verify on re-enables it)';
    if (agent.planMode?.()) return 'plan mode is on, so the check cannot run yet';
    if (activePermissionMode !== 'bypass') return 'rerunning the check needs interactive approval';
    if (getToolRule(toolRules, 'run_tests') === 'deny' || getToolRule(toolRules, 'bash') === 'deny') return 'a deny rule blocks running checks';
    if (commandBlockReason(agent.projectConfig, { name: 'bash', args: { command } })) return 'the project config blocks this command';
    if (destructiveShellReason(command)) return 'the check command looks destructive and was not run';
    return null;
  };
  // Run a runnable check against the final state before any unverified
  // ending: the configured/detected command, else a syntax parse of the
  // changed files. Covers the paths that used to end unverified with a
  // check sitting right there — no verify object, a prompt the coding
  // classifier missed, a resumed task with no new edits. Auto-approve
  // only; deny rules and plan mode win via checkRerunAllowed.
  // Returns 'passed', 'failed', or null (nothing runnable / not allowed).
  const runFinalCheckIfRunnable = async () => {
    if (!root || !changed.size || progress.blocked) return null;
    if (observedCheck === 'passed' || metrics.verification === 'passed') return 'passed';
    if (agent.verify?.enabled === false) return null;
    await refreshVerifyCommand();
    const command = agent.verify?.command || await detectVerifyCommand(root, [...changed]).catch(() => null) || plannedVerifyCheck();
    if (command && checkRerunAllowed(command)) {
              if (agent.verbose) console.log(C.dim(`  [verify] Running ${command} to check the final state.`));
      const run = await runCheckWithFallback(command);
      if (run.passed && isSyntaxOnlyCommand(run.command)) {
        recordSummaryCheck(metrics.summaryChecks, run.command, 'syntax_only');
        observedCheck = 'syntax_only';
        observedCheckCommand = run.command;
        metrics.observedCheck = 'syntax_only';
        metrics.verification = 'syntax_only';
        if (!cleanScreen) console.log(C.dim(`  [verify] Syntax checked, not run: ${run.command}. Run the tests or smoke check to verify behavior.`));
        return 'syntax_only';
      }
      recordSummaryCheck(metrics.summaryChecks, run.command, run.passed ? 'passed' : 'failed');
      if (run.passed) {
        observedCheck = 'passed';
        observedCheckCommand = run.command;
        metrics.observedCheck = 'passed';
        metrics.verification = 'passed';
        pendingProjectChecks.delete(command);
        incompleteLocalChecks.delete(command);
        return 'passed';
      }
      observedCheck = 'failed';
      metrics.observedCheck = 'failed';
      metrics.verification = 'failed';
      metrics.lastCheckFailure = { command: run.command, exit: exitCodeOf(run.output), outputTail: String(run.output || '').slice(-2000) };
      noteUnverified(run.command, 'the check ran against the final state and failed',
        `fix the failure, then rerun ${run.command}`);
      return 'failed';
    }
    if (activePermissionMode === 'bypass' && !agent.planMode?.()) {
      const syntax = await syntaxCheckChangedFiles(root, [...changed]);
      if (syntax.failures.length) {
        recordSummaryCheck(metrics.summaryChecks, 'syntax check', 'failed');
        metrics.verification = 'failed';
        metrics.lastCheckFailure = { command: syntax.failures[0].command, exit: 1, outputTail: String(syntax.failures[0].error || '').slice(-2000) };
        noteUnverified(syntax.failures[0].command,
          `syntax check failed on ${syntax.failures[0].file}: ${syntax.failures[0].error}`,
          `fix ${syntax.failures[0].file}, then rerun the check`);
        return 'failed';
      }
      if (syntax.checked.length) {
        // A real focused test already passed after the last edit: do not
        // replace that evidence with a syntax-only status; let the finish
        // gates judge the focused pass. A syntax-only check alone is never
        // verified.
        if (metrics.focusedCheckPassed) return null;
        recordSummaryCheck(metrics.summaryChecks, 'syntax check', 'syntax_only');
        observedCheck = 'syntax_only';
        metrics.observedCheck = 'syntax_only';
        metrics.verification = 'syntax_only';
        if (!cleanScreen) console.log(C.dim(`  [verify] Syntax checked on ${syntax.checked.length} changed file(s), not run: ${command || 'run the tests or smoke check to verify behavior'}.`));
        return 'syntax_only';
      }
    }
    if (command) {
      noteUnverified(command, checkRerunBlockReason(command) || 'the check did not run',
        `run ${command} to verify`);
    }
    return null;
  };
  let lastToolFailure = null;
  // Provider-outage survival (lib/outage.mjs): a task turn whose every
  // route times out checkpoints and re-walks with backoff instead of
  // ending, bounded by the outage budget. Only a resolved timeouts
  // policy arms it — production always passes one; direct turn()
  // callers without one keep the old fast ending. Sub-agents get a
  // shorter leash so a side quest cannot stack waits on the parent.
  const outageBudgetMs = agent.outageWaitMs ?? agent.timeouts?.outageWaitMs ?? 0;
  const outage = createOutageSurvivor({
    budgetMs: agent.isSubagent ? Math.min(outageBudgetMs, 300_000) : outageBudgetMs,
    now,
  });
  const buildFinishStageNow = () => Boolean(
    root && !chatIntent.chat && !agent.isSubagent &&
    (generatedSuitePresent(root) || metrics.specAuthored ||
      activeBuildState?.phase === 'generated' || activeBuildState?.phase === 'verified' ||
      observedCheck === 'passed' || metrics.verification === 'passed' ||
      metrics.buildVerification?.stage === 'tests' || metrics.buildVerification?.stage === 'smoke'),
  );
  const outageSleep = agent.outageSleep ?? ((ms) => sleepAbortable(ms, agent.abortSignal, 'provider outage wait'));
  // Hard plan-step no-progress cap (J phone 2026-12-18, 35m45s on
  // plan step 1): outage/retry/route-switch never reset this clock,
  // only a landed write, a passed check, or plan advance does.
  const planCap = createPlanStepCap({
    capMs: agent.planStepCapMs ?? planStepCapMsFromEnv(),
    now,
  });
  const planCapState = () => {
    const state = planCap.notePlan(todoItems.length ? todoItems : planSteps);
    workStatus.setPlanCapDeadline?.(state?.deadlineMs ?? null);
    return state;
  };
  // Checkpoint earlier: a substantive task writes its resume record
  // before the first provider call, not only after a wipeout. A
  // process killed during a long first wait (or an outage wait)
  // then resumes with "continue" instead of losing the task; a
  // concluded turn clears it exactly as before.
  if (outageEligibleTask({
    coding: progress.coding, outputFile: progress.outputFile,
    planOpen: todoItems.some((t) => t.status !== 'completed') || planSteps.some((s) => !s.done),
    resumed: Boolean(resumedTask), request: originalRequest,
  })) {
    await saveTaskCheckpoint('in_progress');
  }
  const seenReads = new Map();
  const readContents = new Map();
  // Files whose covering-test note already fired this turn.
  const relatedTestNoted = new Set();
  const recentCalls = [];
  // Big-build module swarm: give one small independent module per route at
  // once inside each provider's own limit, validate/write/checkpoint as each
  // lands, and generate the real build test locally. Only active when the
  // CLI supplies the real-route writer, so deterministic fake-model tests
  // keep their existing path.
  if (root && !chatIntent.chat && !agent.isSubagent &&
      typeof agent.swarmModuleRoutes === 'function' && typeof agent.swarmModuleWrite === 'function' &&
      process.env.TERMUX_CODE_MODULE_SWARM !== '0' &&
      (activeBuildState?.plan?.length || bigPlan?.order?.length)) {
    const planOrder = [...new Set((activeBuildState?.plan?.length ? activeBuildState.plan : (bigPlan?.order || [])).map(String).filter(Boolean))];
    let swarmRoutes = [];
    try { swarmRoutes = agent.swarmModuleRoutes() || []; } catch { swarmRoutes = []; }
    if (planOrder.length >= 6 && swarmRoutes.length && moduleSwarmApplies(originalRequest)) {
      const buildStateBefore = activeBuildState;
      const swarmRes = await runModuleSwarm({
        root, plan: planOrder, routes: swarmRoutes,
        complete: (route, msgs, opts) => agent.swarmModuleWrite(route, msgs, opts),
        originalPrompt: originalRequest,
        log: (line) => console.log(C.dim(`  ${line}`)),
        signal: agent.abortSignal,
        onLanded: async (rel, content) => {
          changed.add(rel);
          progress.changed = true;
          try { markPlanStepsDoneForFiles([rel]); } catch { /* plan update best effort */ }
          try {
            await persistBuildState({
              landed: [{ path: rel, lines: content ? content.split('\n').length : 0 }],
            });
            await saveTaskCheckpoint('module_landed');
          } catch { /* checkpoint best effort */ }
        },
      });
      if (swarmRes.ran) {
        const allOnDisk = planOrder.every((rel) => existsSync(path.join(root, rel)));
        if (swarmRes.failed.length) {
          if (!cleanScreen) console.log(C.amber(`  [module-swarm] ${swarmRes.failed.length} module(s) still need another pass: ${swarmRes.failed.slice(0, 6).map((f) => f.rel).join(', ')}`));
        }
        if (allOnDisk) {
          markPlanStepsDoneForFiles(planOrder);
          planSteps = planSteps.map((s) => ({ ...s, done: true }));
          todoItems = todoItems.map((t) => ({ ...t, status: 'completed' }));
          agent._turnTodos = todoItems;
          metrics.summaryPlan = planRecord(planSteps);
          await persistBuildState({ phase: swarmRes.testOk ? 'verified' : 'planned' });
          if (swarmRes.testOk) {
            observedCheck = 'passed';
            observedCheckCommand = 'node --test build.test.mjs';
            metrics.observedCheck = 'passed';
            metrics.verification = 'passed';
            recordSummaryCheck(metrics.summaryChecks, 'node --test build.test.mjs', 'passed');
            const done = await concludeVerifiedIfDone('after the module swarm landed every file and build.test.mjs passed');
            if (done) return done;
          }
        } else if (buildStateBefore && activeBuildState) {
          try { await saveTaskCheckpoint('module_swarm_partial'); } catch { /* best effort */ }
        }
      }
    }
  }
  for (let window = 0; window <= maxContinuations && spent < budget; window++) {
    let stillWorking = false;
    for (let step = 0; step < windowSize && spent < budget; step++, spent++) {
    if (hotPendingBuild && hotReexec && !agent.isSubagent) {
      await saveTaskCheckpoint('hot_update');
      try { await agent.checkpoint?.(); } catch { /* checkpoint file already saved */ }
      hotReexec(hotPendingBuild, { resume: true }); // child narrates after smoke passes
    }
    // A generated app already on disk (fresh or resumed from build state):
    // verify tests + smoke locally now. A passing build concludes verified
    // here, before any model call, so no extra model reply or provider wait
    // can strand a finished build.
    if (root && !chatIntent.chat && !agent.isSubagent &&
        (generatedSuitePresent(root) || activeBuildState?.phase === 'generated') &&
        (specPhase.authored || activeBuildState?.phase === 'generated' || activeBuildState?.phase === 'verified' ||
          metrics.buildVerification?.stage === 'tests' || metrics.buildVerification?.stage === 'smoke')) {
      const built = await attemptBuildFinish(metrics.buildVerification
        ? 'after the generated app changed'
        : 'from the generated app on disk');
      if (built) return built;
    }
    // The wall-clock budget outranks the step budget: a step that starts
    // after the deadline never runs, however many steps are left.
    if (budgetSpent()) return stopForBudget();
    if (specPhase.active) {
      specPhase.steps += 1;
      const exhausted = specPhase.failures >= SPEC_MAX_ATTEMPTS || specPhase.steps > SPEC_MAX_STEPS;
      if (exhausted) {
        const why = specPhase.failures >= SPEC_MAX_ATTEMPTS
          ? `app_spec validation failed ${specPhase.failures} times (limit ${SPEC_MAX_ATTEMPTS} attempts)`
          : `the spec step did not finish within ${SPEC_MAX_STEPS} model steps`;
        const errLines = specPhase.lastErrors?.length ? specPhase.lastErrors.join('; ') : 'no validation result was returned';
        const note = `Turn incomplete: app-spec authoring failed because ${why}. Exact reason: ${errLines}. Nothing was generated and no stub file was written.`;
        if (!cleanScreen) console.log(C.amber('  [spec] ' + note));
        metrics.stopReason = 'spec_authoring_failed';
        metrics.specAuthoring = {
          attempts: specPhase.failures, steps: specPhase.steps,
          errors: specPhase.lastErrors || [], lastResult: String(specPhase.lastResult || '').slice(0, 2000),
        };
        metrics.verification = 'not_run';
        metrics.remainingDeliverables = [`app-spec.json is not valid yet: ${errLines}`];
        messages.push({ role: 'assistant', content: note });
        await reportTaskCheckpoint('spec_authoring_failed');
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
    }
    // Plan-step cap expiry: skip the stuck part once (next part a
    // different way), second expiry stops honest. Never 35m on
    // step 1 again, whatever the outage/retry timers did.
    const capState = planCapState();
    if (capState?.expired) {
      const verifiedCap = await concludeVerifiedIfDone('instead of stopping on the plan-step cap');
      if (verifiedCap) return verifiedCap;
      const planList = todoItems.length ? todoItems : planSteps;
      const hasNextPart = planList.some((item, i) => i > capState.index &&
        !(item.done === true || item.status === 'completed' || item.blocked || item.status === 'blocked'));
      if (planCap.skips < 1 && hasNextPart) {
        if (todoItems[capState.index]) todoItems[capState.index].status = 'blocked';
        if (planSteps[capState.index]) planSteps[capState.index].blocked = true;
        planCap.noteSkip();
        if (!cleanScreen) console.log(C.amber(`  [plan-cap] No real progress on ${capState.planStep} for ${formatElapsed(capState.ageMs)}; skipping that part and moving to the next part a different way.`));
        messages.push({ role: 'user', content: `[Plan-step cap] No real progress on ${capState.planStep} for ${formatElapsed(capState.ageMs)} (hard cap ${formatElapsed(capState.capMs)}). That part is skipped/blocked. Move to the next unfinished part now and do it a completely different way. Do not return to the skipped part this turn.` });
        notePlanProgress();
      } else {
        const note = `Turn incomplete: no real progress on ${capState.planStep} for ${formatElapsed(capState.ageMs)} (hard plan-step cap ${formatElapsed(capState.capMs)}). Stopping honestly instead of sitting on one plan step; checkpoint kept.`;
        if (!cleanScreen) console.log(C.amber('  [plan-cap] ' + note));
        metrics.stopReason = 'plan_step_timeout';
        metrics.remainingDeliverables = [...new Set([...(metrics.remainingDeliverables || []),
          `${capState.planStep} made no real progress for ${formatElapsed(capState.ageMs)} and hit the hard plan-step cap`])];
        noteUnverified(observedCheckCommand || agent.verify?.command || 'project check',
          `no real progress on ${capState.planStep} within the hard cap`,
          'resume from the checkpoint, or split that part smaller');
        await reportTaskCheckpoint('plan_step_timeout');
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
    }
    // Visible budget: the ceiling is real and finite, so a long job shows
    // where it is instead of looking stuck. A new window says so explicitly.
    const stepBudget = Math.max(1, budget);
    workStatus.beginStep({ step: spent + 1, budget: stepBudget, plan: todoItems.length ? todoItems : planSteps });
    if (agent.stream?.phase) agent.stream.phase('working', { step: spent + 1, budget: stepBudget });
    if (realTxRequired) {
      const rtx = currentRealTxState();
      if (realTxFinishIssue(rtx)) {
        const key = `step-${spent + 1}-${rtx.simulation}-${rtx.realTx}`;
        if (key !== lastRealTxProgressKey) {
          lastRealTxProgressKey = key;
          console.log(C.dim(`  [progress] Step ${spent + 1}/${stepBudget}: real transaction test is still open. Next: ${realTxNextLine(rtx)}`));
        }
      }
    }
    if (!compactProgress && step === 0 && window > 0) {
      if (!cleanScreen) console.log(C.dim(`  [continuing] window ${window + 1}/${maxContinuations + 1} · step ${spent + 1}/${stepBudget}`));
    } else if (!compactProgress && agent.showStepCounter !== false) {
      console.log(C.dim(`  [step ${spent + 1}/${stepBudget}]` +
        (anchor.goal && (progress.coding || anchor.deliverables.length) ? ` ${scrubSecrets(anchor.goal).slice(0, 70)}` : '')));
    }
    notePlanProgress();
    // Adapt local planning to evidence from the current turn. This does not
    // change provider effort, tool permissions, refusals, or stop conditions.
    const localPlan = runtimePlanning({
      prompt: originalRequest,
      mode: agent.reasoning?.mode,
      effort: agent.reasoning?.effort,
      changedFiles: changed.size,
      checkFailed: observedCheck === 'failed' || metrics.verification === 'failed',
      blocked: progress.blocked,
    });
    if (messages[0]?.role === 'system') {
      const openStep = planSteps.find((step) => !step.done)?.text ?? null;
      messages[0] = { ...messages[0], content: withTaskAnchor(
        withRuntimePlanning(messages[0].content, localPlan),
        { ...anchor, checkCommand: agent.verify?.command ?? anchor.checkCommand },
        { doneFiles: [...changed].filter((f) => root && existsSync(path.join(root, f))), openPlan: openStep, verified: metrics.verification === 'passed' || observedCheck === 'passed' },
      ) };
    }
    if (localPlan && metrics.runtimePlanning !== localPlan.phase) {
      metrics.runtimePlanning = localPlan.phase;
      if (agent.verbose) console.log(C.dim(`  [adaptive local planning] ${localPlan.effort} · ${localPlan.phase}`));
    }

    // Compact BEFORE the call, so a long session shrinks instead of
    // overflowing a small model's context window. The budget follows the
    // selected model's window: 80% by default, with char/message overrides
    // still available for deliberate experiments.
    const contextBudget = contextBudgetFor(model);
    let archived = false;
    const archiveOnce = async () => {
      if (archived || typeof agent.archiveContext !== 'function') return;
      archived = true;
      await agent.archiveContext().catch(() => null);
    };
    const micro = microCompact(messages, { maxChars: contextBudget.microChars });
    if (micro) {
      await archiveOnce();
      if (agent.verbose) console.log(C.dim(`  [context] micro-compacted ${micro.changed} large tool result(s), ${Math.round(micro.saved / 1000)}k chars replaced with excerpts`));
    }
    const stagedFirstCallPending = Boolean(agent.promptContext?.reference) && !isBigPromptIngested(messages, agent.promptContext);
    if (!stagedFirstCallPending && needsCompaction(messages, { ...contextBudget, calibration: agent.tokenCalibration || 1 })) {
      const compactSessionId = agent.sessionId ?? null;
      const compactPayload = eventPayload({ event: 'PreCompact', sessionId: compactSessionId, cwd: root, reason: 'context_budget', extra: { message_count: messages.length, chars: contextChars(messages) } });
      const preCompact = await runEventHooks(hooks, 'PreCompact', { root, sessionId: compactSessionId, payload: compactPayload, promptRunner: hookPromptRunner, onWarning: hookWarn });
      if (preCompact.blocked) {
        if (!cleanScreen) console.log(C.amber(`  [hook] PreCompact blocked: ${preCompact.reason}`));
      } else {
        await archiveOnce();
        narration.start('Compacting context', 'summarizing older messages');
        const res = await compactInPlace(messages, {
          summarize: agent.summarize,
          ...contextBudget,
          calibration: agent.tokenCalibration || 1,
          keepChars: contextBudget.keepChars,
          keepTurns: contextBudget.keepTurns,
          todos: agent.todos || [],
          pinnedPrompt: agent.promptContext || null,
        }).catch(() => null).finally(() => narration.stop());
        if (res) {
          if (agent.verbose) console.log(C.dim(`  [context] compacted ${res.dropped} older messages (${Math.round(res.before / 1000)}k → ${Math.round(res.after / 1000)}k chars${res.usedModel ? ', model summary' : ', digest only'}${res.pinnedPrompt ? (res.originalPromptPreserved ? ', original prompt pinned' : ', original prompt pin failed') : ''})`));
          if (agent.metrics && agent.promptContext) {
            agent.metrics.contextCompactions = Number(agent.metrics.contextCompactions || 0) + 1;
            agent.metrics.originalPromptPreserved = hasPinnedPromptReference(messages, agent.promptContext);
          }
          await agent.onContextCompacted?.(res);
          await runEventHooks(hooks, 'PostCompact', {
            root, sessionId: compactSessionId,
            payload: eventPayload({ event: 'PostCompact', sessionId: compactSessionId, cwd: root, reason: 'context_budget', extra: { dropped: res.dropped, before: res.before, after: res.after } }),
            promptRunner: hookPromptRunner, onWarning: hookWarn,
          });
        }
      }
    }

    // Default: goal, step against the plan, waiting on a model reply.
    // Verbose names the brain and lets the chain walk update the line
    // through onProviderEvent, queue facts and all.
    resetProviderNarration();
    noteGoalOnce();
    if (agent.verbose) {
      const who = sanitizeNarrationText(`${model.provider}/${model.id}`, { max: 90 });
      const waitLimit = agent.timeouts?.providerWaitMs;
      narration.start(
        `${step === 0 ? 'Thinking' : 'Working'} · waiting on ${who}`,
        waitLimit ? `total wait limit ${formatElapsed(waitLimit)}` : '',
      );
    } else {
      startWorkWait();
    }
    syncBigPromptContinuation();
    researchKitInjectNextSpec();
    let reply;
    streamedThisReply = '';
    resetStreamGate();
    const previousDelta = activeStreamDelta;
    const previousToolDelta = activeToolDelta;
    let toolDeltaVisible = false;
    let lastToolPaint = 0;
    let lastToolPaintKey = '';
    if (liveStreaming) {
      activeStreamDelta = (chunk) => {
        workStatus.working('a free model is writing the reply');
        workStatus.progress('model reply coming in');
        streamGate.push(chunk);
      };
      activeToolDelta = (delta) => {
        const now = Date.now();
        if (!delta.complete && now - lastToolPaint < 70) return;
        lastToolPaint = now;
        if (!streamedThisReply) narration.stop();
        // Name and state only. Partial arguments are raw model output
        // and can carry file contents or secrets; they never paint.
        const toolName = sanitizeNarrationText(delta.name || 'tool', { max: 60 }) || 'tool';
        // Append once per tool, never repaint in place: a redrawn
        // line yanks a scrolled-up reader back to the bottom.
        // No appended waiting/preparing lines (J 2026-12-17: wait
        // for response, repeated). The one live wait line carries
        // goal/step/elapsed; the tool header prints when it runs.
        void toolName; void lastToolPaintKey;
        workStatus.working('a free model is preparing the next tool call');
        workStatus.progress('tool call coming in');
        toolDeltaVisible = true;
      };
    }
    let completionStarted = Date.now();
    try {
      completionStarted = Date.now();
      // A formatting correction is request-scoped: repeated invalid payloads
      // and repair messages should not become history or fuel compaction.
      // Name the intended call when the parser could identify it, so the
      // model re-sends the call it was trying to make instead of moving
      // on to something else (live 2026-12-10: a malformed first
      // write_file was never re-attempted). Only the tool name is ever
      // included — never the raw malformed text.
      await phaseFlushChain;
      // After a phase gate passes, start the next deliverable with a clean
      // short context: only the system prompt + the new phase focus prompt
      // are sent, never the old phase's spec reads/tool results.
      const liveFocus = String(stagedPromptContext?.focusPhaseId || '').trim();
      if (liveFocus && focusPhaseSeen && liveFocus !== focusPhaseSeen &&
          Array.isArray(messages) && messages.some((m) => m?.role === 'user')) {
        const sys = messages.find((m) => m?.role === 'system');
        messages.length = 0;
        if (sys) messages.push(sys);
        messages.push({ role: 'user', content: '## Pinned original request (kept intact on disk)' });
        syncBigPromptContinuation();
        if (!cleanScreen) console.log(C.dim(`  [phase] Now working one file at a time: ${stagedPromptContext.focusDeliverable || liveFocus}.`));
      }
      if (liveFocus) focusPhaseSeen = liveFocus;
      if (pendingStepFailureNotice) {
        messages.push({ role: 'user', content: pendingStepFailureNotice });
        pendingStepFailureNotice = '';
      }
      const correction = protocolRetryPending ? {
        role: 'user',
        content: protocolRetryCorrection,
      } : null;
      protocolRetryPending = false;
      protocolRetryCorrection = null;
      const promptEstimate = contextTokens(messages) + (correction ? estimateTokens(correction.content) : 0);
      if (correction) messages.push(correction);
      try {
        // Outage survival: a full provider wipeout on a task turn is
        // waited out in place — checkpoint, backoff, re-walk the same
        // step with the same context — instead of ending the task and
        // waiting for the owner to resume. Bounded by the outage
        // budget/cycle cap and the turn deadline; plain chat and
        // failures waiting cannot fix throw straight to the handler
        // below, exactly as before.
        for (;;) {
          const firstSliceStep = metrics.completionCalls === 0 && metrics.toolResults === 0;
          metrics.completionCalls++;
          try {
            await phaseFlushChain;
            const sliceBudgetMsForWarmup = Number.isFinite(agent.buildBudgetMs) && agent.buildBudgetMs > 0
              ? agent.buildBudgetMs
              : (Number.isFinite(agent.deadlineMs) ? Math.max(0, agent.deadlineMs - turnStartedAt) : 0);
            const sliceWarmupMs = sliceBudgetMsForWarmup > 0 ? Math.max(1, Math.floor(sliceBudgetMsForWarmup * 0.2)) : 0;
            const nextDeliverable = stagedPromptContext?.phases
              ? (stagedPromptContext.phases.find((p) => !phaseDone.has(p.id) && !phaseFailed.has(p.id))?.deliverables?.[0] || '')
              : '';
            if (agent.stream?.providerWait) {
              agent.stream.providerWait({ state: 'waiting', step: spent + 1, attempt: metrics.completionCalls });
            }
            if (pendingBatchCalls.length) {
              const queued = pendingBatchCalls.splice(0, 16);
              if (!cleanScreen) console.log(C.dim(`  [workflow] Running ${queued.length} queued call(s) from the split batch, in order.`));
              reply = { text: '', toolCalls: queued, assistantMessage: { role: 'assistant', content: '' } };
              break;
            }
            reply = await completeFn({
              onProviderEvent, onHordeJob, narration, scope: providerScope,
              seedHordeJobs: firstSliceStep ? (resumedTask?.hordeJobs || []) : [], // seed once, never re-poll a consumed job each step
              promptHash: resumedTask?.promptHash || null,
              // Stall watchdog: checkpoint the step BEFORE the stuck
              // route is cancelled, so the next route resumes exactly
              // here and a killed process still resumes with continue.
              onStallCheckpoint: () => saveTaskCheckpoint('stall_switch').catch(() => null),
              // First step of a slice: switch route if no tool result
              // lands and no route answers in the first 20% of the slice.
              warmupMs: firstSliceStep && sliceWarmupMs > 0 && stagedPromptContext?.path ? sliceWarmupMs : null,
              currentPhase: stagedPromptContext?.currentPhase || '',
              nextDeliverable,
            });
            // Remember the route's real cap and any truncation for this file so
            // the next focus prompt switches to planned pieces when the cap is
            // small. Rebuild the work order now; a truncated reply has no tool
            // result that would otherwise trigger a phase flush.
            if (reply && stagedPromptContext?.focusPhaseId) {
              const cap = Number(reply.maxTokensSent);
              if (Number.isFinite(cap) && cap > 0) stagedPromptContext.routeCap = cap;
              if (reply.truncated && stagedPromptContext.focusDeliverable) stagedPromptContext.truncatedFor = stagedPromptContext.focusDeliverable;
              const fp = (stagedPromptContext.phases || []).find((p) => p.id === stagedPromptContext.focusPhaseId);
              if (fp && fp.deliverables?.length) {
                stagedPromptContext.workOrder = buildFileFocusPrompt(stagedPromptContext, fp, { gate: stagedPromptContext.phaseGate || '' });
              }
            }
            if (reply && process.env.TERMUX_CALL_TRACE === '1') {
              const contextChars = messages.reduce((n, m) => n + String(typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')).length, 0);
              const promptChars = Number.isFinite(reply.promptCharsSent) ? reply.promptCharsSent : contextChars;
              const calls = Array.isArray(reply.toolCalls) ? reply.toolCalls : [];
              const outputChars = Number.isFinite(reply.outputCharsReceived)
                ? reply.outputCharsReceived
                : String(reply.text || '').length + calls.reduce((n, c) => n + JSON.stringify(c.args || {}).length, 0);
              const action = calls.map((c) => {
                const a = c.args || {};
                const where = a.path || a.file || a.section || '';
                const size = (c.name === 'write_file' || c.name === 'append_file') ? `(${String(a.content || '').length}c)` : '';
                return `${c.name}${where ? `:${where}` : ''}${size}`;
              }).join('|') || `none(text=${String(reply.text || '').length}c)`;
              const completion = reply.usage?.completion_tokens ?? reply.usage?.output_tokens ?? 'unknown';
              const waitS = ((Date.now() - completionStarted) / 1000).toFixed(1);
              console.error(`  [call-trace] call=${metrics.completionCalls} wait_s=${waitS} model=${reply.servedModel || reply.hordeWorker || model.id} prompt_chars=${promptChars} context_chars=${contextChars} prompt_tokens~=${promptEstimate} requested_cap=${reply.requestedMaxTokens ?? 'unknown'} allowed_cap=${reply.maxTokensSent ?? 'unknown'} output_chars=${outputChars} completion_tokens=${completion} truncated=${Boolean(reply.truncated)} action=${action}`);
            }
            outage.noteSuccess();
            if (agent.stream?.providerWait) {
              agent.stream.providerWait({ state: 'resolved', step: spent + 1, attempt: metrics.completionCalls });
            }
            break;
          } catch (err) {
            if (budgetSpent()) throw err;
            const decision = outage.decision(err, {
              eligible: outageEligibleTask({
                toolResults: metrics.toolResults,
                changedSize: changed.size,
                coding: progress.coding,
                outputFile: progress.outputFile,
                planOpen: todoItems.some((t) => t.status !== 'completed') || planSteps.some((s) => !s.done),
                resumed: Boolean(resumedTask),
                request: originalRequest,
              }),
              verifiedDone: verifiedDoneNow() && !openTodoGate(),
              // Bounded park: already loop-tripped or research/
              // citation gate already failed = short outage wait,
              // then honest stop (2026-12-18 outage ate 600s).
              troubled: loopBreaker.trips > 0 || citationNudges > 0 ||
                failingCheckRuns >= 3 ||
                (testsProtected(originalRequest) && failingCheckRuns >= 2) ||
                Boolean(planCapState()?.troubled),
              // Outage park may not overshoot the plan-step cap.
              deadlineMs: (() => {
                const capDeadline = planCapState()?.deadlineMs ?? null;
                if (capDeadline === null) return deadlineMs;
                return deadlineMs === null ? capDeadline : Math.min(deadlineMs, capDeadline);
              })(),
              // Hard per-step ceiling across outage re-walks: elapsed
              // counts from this step's first completion attempt.
              stepElapsedMs: Date.now() - completionStarted,
              stepCeilingMs: agent.timeouts?.stepCeilingMs ?? null,
              // Finish-stage outage: bounded retries only, then honest stop.
              finishStage: buildFinishStageNow(),
            });
            if (!decision.retry) {
              if (decision.finishStage || buildFinishStageNow()) {
                // A finish-stage hiccup is not a dead task: auto-continue
                // gets bounded retries while the outage budget is intact.
                metrics.providerHiccup = true;
                metrics.finishStageOutage = {
                  kind: decision.kind || 'outage', reason: decision.reason,
                  waitedMs: decision.waitedMs, budgetMs: decision.budgetMs,
                  cycle: decision.cycle, maxCycles: decision.maxCycles,
                };
                (metrics.reportErrors ||= []).push(
                  `finish-stage provider outage: bounded retries (${decision.cycle}/${decision.maxCycles} cycle(s), ${Math.round(decision.waitedMs / 1000)}s waited, budget ${Math.round(decision.budgetMs / 1000)}s); stopped with an honest incomplete state`,
                );
                if (!cleanScreen) console.log(C.amber(`  [provider] Finish-stage outage (${decision.reason}); stopping with an honest incomplete state instead of waiting out the outage.`));
              }
              throw err;
            }
            metrics.outageCycles = decision.cycle;
            if (err?.parkedRoutes?.length) metrics.parkedRoutes = err.parkedRoutes;
            noteUnverified(observedCheckCommand || agent.verify?.command || 'provider routes',
              `every provider route is unavailable right now (${decision.kind || 'outage'}); waiting and re-walking`,
              'nothing to do: the task resumes itself when a route answers, or resume later');
            const outageCheckpoint = await saveTaskCheckpoint('provider_outage');
            if (agent.checkpoint) {
              try { await agent.checkpoint(); }
              catch { if (!cleanScreen) console.log(C.amber('  [session] Checkpoint failed; recent progress may not be saved.')); }
            }
            const waitText = formatElapsed(decision.delayMs);
            // Say which all-down shape it was: J's instant stop read as
            // "every model wasn't available" with no hint that routes
            // were parked, IP-blocked, or refusing — or that waiting
            // clears it. The wait and the re-walk are the same either
            // way; the words must match what actually happened.
            const outageWhat = decision.kind === 'parked'
              ? 'Every route is parked or rate-limited right now, so no request was sent'
              : decision.kind === 'ip-block'
                ? 'Horde blocked this connection for a bit and the other routes are unavailable'
                : decision.kind === 'refused'
                  ? 'Every route refused or returned nothing usable'
                  : 'Every route timed out or is down';
            const saveStatus = outageCheckpoint ? 'Task checkpoint saved' : 'No task checkpoint saved';
            // Recorded in full for the end report either way.
            (metrics.outageWaits ||= []).push({
              kind: decision.kind, cycle: decision.cycle, maxCycles: decision.maxCycles,
              delayMs: decision.delayMs, budgetMs: decision.budgetMs,
              knownWaitMs: decision.knownWaitMs || 0, waitCapped: Boolean(decision.waitCapped),
              checkpointSaved: Boolean(outageCheckpoint),
            });
            const stepText = planStepText(currentPlanItems(), { activity: workStatus.snapshot?.().activity });
            const goalText = workGoalText(originalRequest);
            const where = stepText ? `Still on ${stepText}` : goalText ? `Working on: ${goalText}` : 'Still working';
            if (agent.verbose) {
              if (!cleanScreen) console.log(C.amber(`  [provider] ${outageWhat}. ${saveStatus}; waiting ${waitText} and walking the chain again (outage cycle ${decision.cycle}/${decision.maxCycles}, budget ${formatElapsed(decision.budgetMs)}${decision.waitCapped ? `; a route is parked for ${formatElapsed(decision.knownWaitMs)} but the chain rechecks sooner` : ''}). Ctrl-C stops.`));
              narration.note(`All providers unavailable. ${saveStatus}; retrying in ${waitText}`);
            } else {
              // One plain line in work terms: where the task stands,
              // how long the wait is, that progress is saved.
              if (!cleanScreen) console.log(C.amber(`  [work] ${where} · waiting ${waitText} before trying again · ${saveStatus.toLowerCase()} · ctrl-c to stop`));
            }
            // Narrate the wait while it runs, in work terms: the
            // live wait line names the goal, the saved checkpoint
            // and the countdown to the next try, refreshed on a
            // tick instead of sitting silent for the whole park.
            const waitStartedAt = Date.now();
            workStatus.failed(`every route is unavailable right now, waiting ${waitText} before trying again (outage cycle ${decision.cycle}/${decision.maxCycles})`);
            const narrateWait = () => {
              const remaining = Math.max(0, decision.delayMs - (Date.now() - waitStartedAt));
              narration.start(
                `${where} · providers unavailable, ${saveStatus.toLowerCase()}`,
                `trying the routes again in ${formatElapsed(remaining)}`,
                { keepElapsed: true },
              );
            };
            narrateWait();
            const waitTick = setInterval(narrateWait, OUTAGE_NARRATION_TICK_MS);
            waitTick.unref?.();
            try {
              await outageSleep(decision.delayMs);
            } finally {
              clearInterval(waitTick);
            }
            if (budgetSpent()) throw err;
            resetProviderNarration();
            if (agent.verbose) {
              narration.start(`Working · retrying after provider outage (cycle ${decision.cycle}/${decision.maxCycles})`, '');
            } else {
              startWorkWait();
            }
          }
        }
      } finally {
        if (correction) {
          const correctionIndex = messages.lastIndexOf(correction);
          if (correctionIndex !== -1) messages.splice(correctionIndex, 1);
        }
      }
      narration.stop();
      if (reply) {
        agent.runErrors?.recover('provider');
        if (providerLastFailure) {
          const okRoute = reply.responseRoute
            ? `${reply.responseRoute.provider}/${reply.responseRoute.id}`
            : `${model.provider}/${model.id}`;
          const okLine = formatInferenceSuccess(okRoute, { detail: `after failed route ${providerLastFailure.route}` });
          metrics.inferenceSuccess = { route: okLine.route, at: new Date().toISOString() };
          if (agent.verbose) console.log(C.dim('  [provider] ' + okLine.line));
        }
      }
      workStatus.progress(reply?.toolCalls?.length
        ? `model replied with ${reply.toolCalls.length} tool call${reply.toolCalls.length === 1 ? '' : 's'}`
        : 'model replied');
      // Flush held stream text (risky claim sentences wait for the
      // qualified final print).
      streamGate.finish();
      activeToolDelta = previousToolDelta;
      toolDeltaVisible = false;
      // Report the last route that returned a reply separately from the
      // model the user chose. A gateway may not identify its underlying worker.
      if (reply?.responseRoute) {
        const route = reply.responseRoute;
        const previous = metrics.lastResponseRoute || model;
        if (agent.verbose && (route.id !== previous.id || route.provider !== previous.provider)) {
          narration.note(`Using ${sanitizeNarrationText(`${route.provider}/${route.id}`, { max: 90 })}`);
        }
        metrics.lastResponseRoute = route;
        recordReportRoute(metrics.reportRoutes, `${route.provider}/${route.id}`, 'used');
        const used = (metrics.routesUsed ||= []);
        const seenRoute = used.find((r) => r.provider === route.provider && r.id === route.id);
        if (seenRoute) seenRoute.steps += 1;
        else used.push({ provider: route.provider, id: route.id, steps: 1 });
      } else if (reply) {
        recordReportRoute(metrics.reportRoutes, `${model.provider}/${model.id}`, 'used');
      }
      // Provider-reported usage, for /cost. Rough on purpose: a gateway or a
      // text-only route may report none, and only real answers are counted.
      if (reply?.usage) {
        const normalized = normalizeUsage(reply.usage);
        // Provider prompt count calibrates the local token estimate so
        // compaction/gauge track the real tokenizer (bounded in lib).
        agent.tokenCalibration = calibrateTokenFactor(promptEstimate, normalized, agent.tokenCalibration || 1);
        const u = (metrics.usage ||= { prompt: 0, completion: 0 });
        u.prompt += normalized.prompt;
        u.completion += normalized.completion;
        u.cacheRead = (u.cacheRead || 0) + normalized.cacheRead;
        u.cacheWrite = (u.cacheWrite || 0) + normalized.cacheWrite;
      }
      if (agent.usageLedger) {
        const completionEstimate = estimateTokens(reply?.text || '') + estimateTokens(JSON.stringify(reply?.toolCalls || []));
        await agent.usageLedger.record({
          model,
          usage: reply?.usage || null,
          estimate: { prompt: promptEstimate, completion: completionEstimate },
          tools: turnTools.splice(0),
          wallMs: Date.now() - completionStarted,
        });
      }
      // /trace: the model's own words for this step, before any tool parsing —
      // the closest thing a text worker has to a visible train of thought.
      if (agent.trace) {
        const raw = String(reply?.text ?? '').trim();
        if (!cleanScreen) if (raw) console.log(C.grey(`  [trace] ${sanitizeNarrationText(raw, { max: 400 })}`));
      }
    } catch (err) {
      activeStreamDelta = previousDelta;
      activeToolDelta = previousToolDelta;
      toolDeltaVisible = false;
      narration.stop();
      // A deadline abort is a budget stop, not a provider failure: no red
      // "no provider answered" box, no 10-minute cooldown, no hijack of
      // the failure counters. The abort signal is the proof — the error
      // text alone ("Upstream timed out") cannot tell them apart.
      if (budgetSpent()) return stopForBudget();
      if (err?.parkedRoutes?.length) metrics.parkedRoutes = err.parkedRoutes;
      // The screen shows only safe categories; the technical cause (status,
      // attempts, upstream detail) goes to .termux-code/logs/errors.log.
      const failedRoute = routeFromFailure(err, `${model.provider}/${model.id}`);
      const providerElapsedMs = Date.now() - completionStarted;
      agent.runErrors?.observeProvider(err, {
        route: failedRoute,
        elapsedMs: providerElapsedMs,
        busy: err instanceof ProviderWaitLimitError || isRetryableFailover(err),
      });
      // A passing check after the last edit is done, whatever killed
      // the providers next: wait-limit, failover wipeout, plain
      // transport error. Only the wait-limit path used to conclude
      // verified; a FailoverError after a passed check ended
      // provider_error with "Task is not verified" over a correct,
      // checked deliverable (reproduced 2026-12-17).
      const verifiedDespiteDeath = await concludeVerifiedIfDone('instead of stopping when the providers died');
      if (verifiedDespiteDeath) return verifiedDespiteDeath;
      await noteRemainingFinishGaps();
      if (err instanceof ProviderWaitLimitError) {
        // Verified work does not need another model turn to be done. Live
        // 2026-12-11 (fresh stress pass T8): the edit landed and the
        // project check passed, then every provider died before the model
        // could say so, and the run exited 1 as "paused work" with a
        // correct, verified deliverable on disk. A passing check recorded
        // after the last edit (observedCheck resets on any later write)
        // is a completion signal only when the plan has no remaining
        // work and independently failed checks are not still open.
        metrics.stopReason = 'provider_wait_limit';
        metrics.reportError = explainError(err);
        noteUnverified(observedCheckCommand || agent.verify?.command || 'provider routes',
          err.emptyRepliesOnly
            ? 'every completed provider attempt returned no usable reply before the wait limit'
            : 'every provider route was still busy or down at the wait limit',
          'resume from the checkpoint');
        if (!cleanScreen) console.log(C.amber('  [provider] ' + formatProviderBusy(failedRoute, { waitedMs: providerElapsedMs, detail: 'wait limit reached' }).line));
        if (err.providerFailures?.length) {
          metrics.providerFailures = err.providerFailures;
          metrics.providerAttemptDetails = err.providerAttemptDetails;
          if (agent.verbose) {
            if (!cleanScreen) console.log(C.dim('  [provider] Before the wait limit: ' + err.providerFailures.join('; ')));
            if (!cleanScreen) if (err.emptyRepliesOnly) console.log(C.dim('  [provider] Completed attempts returned no usable reply. More wait time does not fix an empty reply.'));
          }
        } else if (agent.verbose) {
          if (!cleanScreen) console.log(C.dim('  [provider] No completed provider failure was recorded before the limit. Change it with --provider-wait <seconds>.'));
        }
        if (!cleanScreen) console.log(C.amber('  [provider] No answer this turn — every route was still busy or down at the limit. Ask again, or /model to switch brains.'));
        await reportTaskCheckpoint('provider_wait_limit');
        if (agent.checkpoint) {
          try { await agent.checkpoint(); }
          catch { if (!cleanScreen) console.log(C.amber('  [session] Checkpoint failed; recent progress may not be saved.')); }
        }
        return null;
      }
      if (err instanceof FailoverError) {
        metrics.providerFailures = safeProviderFailureLines(err.attempts);
        metrics.providerAttemptDetails = err.providerAttemptDetails ?? safeProviderAttemptLines(err.attempts);
        if (isHordeIpBlockOnly(err) && !agent.verbose && !agent.oneShot &&
            !agent.isSubagent && !agent.suppressSummary && !agent.autopilot) metrics.hordePause = true;
        const boxWidth = width();
        const unavailable = formatProviderUnavailable(failedRoute, { elapsedMs: providerElapsedMs });
        metrics.providerFailureLine = unavailable.line;
        metrics.providerFailureCategory = unavailable.category;
        const lines = [unavailable.plain, ...chainFailureLines(err, { verbose: agent.verbose, oneShot: agent.statelessOneShot })]
          .flatMap((line) => wrap(line, boxWidth - 4));
        if (cleanScreen) {
          const line = (agent._snagDeduper ||= createNarrationDeduper())
            .note('provider-nothing-answered', '  Snag: nothing answered this time. Continuing automatically.');
          if (line) console.log(C.amber(line));
        } else if (!metrics.hordePause) console.log(
          '\n' +
            box(lines.map((line, i) => (i > 1 ? C.dim(line) : line)), {
              title: C.red('no provider answered'),
              w: boxWidth,
              colour: C.red,
            })
        );
      } else {
        const unavailable = formatProviderUnavailable(failedRoute, { elapsedMs: providerElapsedMs });
        metrics.reportError = unavailable.line;
        metrics.providerFailureCategory = unavailable.category;
        if (cleanScreen) {
          const line = (agent._snagDeduper ||= createNarrationDeduper())
            .note('provider-nothing-answered', '  Snag: nothing answered this time. Continuing automatically.');
          if (line) console.log(C.amber(line));
        }
        else {
          console.log('\n' + box(wrap(unavailable.line, width() - 6), { title: C.red('provider unavailable'), colour: C.red }));
          console.log(C.dim('  /model to switch, or check the key for this provider.\n'));
        }
      }
      if (/\b(?:logos?|brand)\b/i.test(originalRequest) && /\bSVG\b/i.test(originalRequest)) {
        metrics.localAlternative = 'termux-code --brand-studio';
        console.log('  Offline SVG interview and previews: ' + metrics.localAlternative);
      }
      if (/\breceipts?\b/i.test(originalRequest) && /\b(?:excel|workbook|spreadsheet)\b/i.test(originalRequest)) {
        metrics.localAlternative = 'termux-code --receipt-workbook <directory>';
        console.log('  Offline receipt OCR and Excel export: ' + metrics.localAlternative);
      }
      metrics.stopReason = 'provider_error';
      if (err instanceof FailoverError) {
        if (err.zeroRequests === true || err.pinnedUnavailable) metrics.noEligibleRoute = true;
        if (err.guestTurnSpent === true) metrics.guestTurnSpent = true;
      }
      noteUnverified(observedCheckCommand || agent.verify?.command || 'provider routes',
        'every provider route failed before the task finished',
        'wait for a provider to answer, then resume; the task checkpoint is kept');
      if (!cleanScreen) if (!metrics.hordePause) console.log(C.amber('  [workflow] Task interrupted by provider failure; checkpoint saved so continue resumes exactly here.'));
      await reportTaskCheckpoint('provider_error');
      // Also checkpoint on the first completion failure, before any tool
      // result exists. Keep the provider error as the original stop reason.
      if (agent.checkpoint) {
        try {
          await agent.checkpoint();
        } catch {
          if (!cleanScreen) console.log(C.amber('  [session] Checkpoint failed; recent progress may not be saved.'));
        }
      }
      return null;
    }
    activeStreamDelta = previousDelta;
    narration.stop();
    if (stagedPromptContext) stagedPromptContext.lastReply = String(reply.text || '').slice(0, 600);
    if (budgetSpent()) return stopForBudget();

    if (reply.toolCalls.length) {
      if (streamedThisReply) process.stdout.write('\n');
      if (agent.verbose) {
        if (!cleanScreen) console.log(C.dim('  [model] Proposed next action (not a verified result)'));
        if (reply.text && !streamedThisReply) printAnswer(reply.text, { intermediate: true });
      } else if (reply.text && !streamedThisReply) {
        // One short plain progress line; promise lines and plan chatter are /verbose only.
        const preamble = plainUpdateText(stripPromiseLines(reply.text), { maxLines: 1, maxChars: 160 });
        if (preamble) console.log('\n' + C.dim(preamble));
      }
    } else if (!reply.text && !reply.toolCalls.length) {
      // A blank turn used to end the message with nothing on screen at all.
      console.log('\n' + C.dim('(empty reply — the model returned nothing; ask again, or /model for a different brain)'));
    }
    // Invalid protocol-only replies are not part of the conversation and
    // malformed calls never execute. In production the failover chain
    // already handed the correction back on that route and walked to the
    // next model, so an invalid reply reaching here means every route
    // was tried or the caller is a single-route stub: two correction
    // retries with the exact shape, then stop with the blocker named.
    // A truncated call is not a format error; the continue-in-smaller-
    // pieces nudge below owns it.
    if (!reply.toolCalls.length && reply.textProtocolErrors?.length && !reply.truncated) {
      if (protocolRetries >= repairBudget) {
        const verified = await concludeVerifiedIfDone('instead of stopping on invalid tool calls');
        if (verified) return verified;
        if (!cleanScreen) console.log(C.red('  [tools] Stopped: every model tried returned invalid tool requests, even after correction retries. No tool ran for that reply.'));
        if (metrics.toolResults > 0) {
          if (!cleanScreen) console.log(C.amber(`  [workflow] Earlier tool results recorded this turn: ${metrics.toolResults}. Checkpoint saved; the task continues automatically or /resume picks it up.`));
        }
        metrics.stopReason = 'tool_protocol_error';
        noteUnverified(observedCheckCommand || agent.verify?.command || 'tool calls',
          'every model tried returned invalid tool requests, even after correction retries',
          'resume from the checkpoint');
        await reportTaskCheckpoint('tool_protocol_error');
        if (agent.checkpoint) {
          try { await agent.checkpoint(); }
          catch { if (!cleanScreen) console.log(C.amber('  [session] Checkpoint failed; recent progress may not be saved.')); }
        }
        return null;
      }
      protocolRetries += 1;
      protocolRetryPending = true;
      protocolRetryCorrection = protocolCorrection(reply) +
        (protocolRetries >= repairBudget ? '\nThis is the last correction retry: reply with ONLY the <tool_call> block, nothing else.' : '');
      if (!cleanScreen) console.log(C.dim(`  [tools] ${reply.textProtocolErrors.length} invalid tool request(s) in this reply; none ran. Handing back the exact call shape (${protocolRetries}/${repairBudget}).`));
      stillWorking = true;
      continue;
    }
    // A usable reply resets the correction budget: invalid calls early in
    // a long turn must not stop it twenty steps later.
    if (reply.toolCalls.length || !reply.textProtocolErrors?.length) protocolRetries = 0;

    messages.push(reply.assistantMessage);
    if (reply.text && agent.stream?.assistant) agent.stream.assistant(reply.text);

    // A reply that was cut off at the token limit with no tool call to run:
    // the model was mid-answer, not finished. Say so and let it carry on.
    if (!reply.toolCalls.length && reply.truncated && truncations < 3) {
      truncations += 1;
      // Salvage first (speed, 2026-12-18): a write cut off mid-content
      // used to discard the whole chunk; 3 truncations = 6 minutes, 0
      // lines. Land the complete lines already generated, then the
      // nudge continues with append_file from real disk state.
      let salvaged = null;
      try {
        // During the spec step no partial file is salvaged: a truncated
        // reply lands nothing and the model retries with the compact
        // app_spec call, so a bad hand-written app-spec.json can never
        // be seeded by truncation salvage.
        const s = root && !specPhase.active ? salvageTruncatedWrite(reply.assistantMessage?.content || reply.text) : null;
        if (s) {
          const full = await resolveSafe(root, s.path);
          await fs.mkdir(path.dirname(full), { recursive: true });
          const before = existsSync(full) ? await fs.readFile(full, 'utf8') : '';
          // A truncated write_file must never overwrite an existing file with
          // partial content. An append to a complete valid file must keep it
          // valid (same rule as the normal append guard). Write atomically via
          // a temp sibling so a crash cannot leave a half file behind.
          const target = truncatedWriteTarget(s, before);
          const next = target.next;
          let reject = target.ok ? '' : target.reason;
          if (!reject && before.trim() && /\.(?:mjs|cjs|js)$/i.test(s.path) && writeCompleteness(before, { path: s.path }).complete) {
            const synErr = await syntaxCheckText(full, next).catch(() => '');
            if (synErr) reject = `kept existing valid file; truncated chunk would break syntax (${String(synErr).slice(0, 80)})`;
          }
          if (reject) {
            if (agent.verbose) console.log(C.dim(`  [workflow] Truncated reply not landed in ${s.path}: ${reject}.`));
            messages.push({ role: 'user', content: `[Truncated write kept safe] ${reject}. Send a smaller COMPLETE piece now (at most ~${Math.max(250, Math.floor((adaptiveState.chunk || 2000) / 2))} chars) using ${s.name === 'append_file' ? 'append_file' : 'write_file'} so the file stays valid.` });
            stillWorking = true;
            continue;
          }
          const tmp = `${full}.${process.pid}.salvage.tmp`;
          await fs.writeFile(tmp, next, 'utf8');
          await fs.rename(tmp, full);
          const total = countLines(await fs.readFile(full, 'utf8'));
          metrics.fileLines = metrics.fileLines || {};
          metrics.fileLines[s.path] = { path: s.path, lines: total };
          changed.add(s.path);
          salvaged = { ...s, total };
          if (agent.verbose) console.log(C.dim(`  [workflow] Reply truncated; salvaged ${countLines(s.content)} lines into ${s.path} (now ${total}) instead of discarding the chunk.`));
        }
      } catch { salvaged = null; }
      if (!salvaged && agent.verbose) console.log(C.dim(`  [workflow] Reply hit the token limit; asking the model to continue in smaller pieces (${truncations}/3).`));
      messages.push({ role: 'user', content: specPhase.active
        ? '[Spec step] Your reply was cut off and nothing was written. Do not hand-write app-spec.json or code. Send ONE small app_spec call: {"action":"author","app_name":"...","title":"...","collections":[3 collections with compact fields like "title:string","servings:integer","status:enum:draft|published|archived"]}. Keep the whole call under 1500 characters.'
        : truncatedResumeNudge(Object.values(metrics.fileLines || {}), adaptChunk({ truncated: true }).chunk) });
      stillWorking = true;
      continue;
    }

    // A blank reply used to end the turn as "empty_answer". One plain re-ask
    // is cheap and usually enough for a cold worker.
    if (!reply.toolCalls.length && !String(reply.text ?? '').trim() && emptyRetries < 1) {
      emptyRetries += 1;
      if (agent.verbose) console.log(C.dim('  [workflow] Empty reply; asking once more.'));
      // Drop the blank assistant message: several providers reject an empty one.
      if (messages[messages.length - 1] === reply.assistantMessage) messages.pop();
      messages.push({ role: 'user', content: EMPTY_REPLY_NUDGE });
      stillWorking = true;
      continue;
    }

    // Plain chat answer-only: a tool call on a chat turn runs
    // nothing — no file, no command, no check. One correction, then
    // the turn concludes with whatever text it has (or a plain
    // failure line), never a task loop over a chat prompt.
    if (chatIntent.chat && reply.toolCalls.length) {
      metrics.chatToolAttempts = (metrics.chatToolAttempts || 0) + 1;
      if (metrics.chatToolAttempts >= 2) {
        const text = String(reply.text ?? '').trim();
        if (text) {
          metrics.stopReason = 'model_answer';
          printAnswer(text);
          return text;
        }
        metrics.stopReason = 'chat_tool_loop';
        const note = 'I could not answer that in chat — the model kept trying to run tools instead of replying. Ask again.';
        if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
        if (!cleanScreen) console.log(C.amber('  [chat] ' + note));
        return null;
      }
              if (agent.verbose) console.log(C.dim('  [chat] Plain chat: no tools run; asking for the answer in text only.'));
      messages.push({ role: 'user', content: CHAT_TOOL_CORRECTION });
      stillWorking = true;
      continue;
    }

    // "I'll write the script now." with no call is a plan, not a result. This
    // was only caught on the Horde route; any provider can do it. Limited to
    // turns that are plainly mid-task (a tool already ran, or an implementation
    // request) and never to a reply that ends in a question to the user.
    const promisedAction = !reply.toolCalls.length && !chatIntent.chat && !progress.blocked && promisesAction(reply.text);
    if (
      !reply.toolCalls.length &&
      stallNudges < 2 &&
      !progress.blocked &&
      (spent > 0 || progress.coding || promisedAction) &&
      !/\?\s*$/.test(String(reply.text ?? '').trim()) &&
      (isStalledPreamble(reply.text) || promisedAction)
    ) {
      stallNudges += 1;
      noteRecovery(promisedAction
        ? `Reply promised an action with no tool call; asking for the real call (${stallNudges}/2).`
        : `Reply was an intention, not an action; asking for the next tool call (${stallNudges}/2).`);
      messages.push({ role: 'user', content: promisedAction ? actionNudge(reply.text) : STALL_NUDGE });
      await saveTaskCheckpoint('stalled');
      if (agent.checkpoint) await agent.checkpoint();
      stillWorking = true;
      continue;
    }

    // False read-only claim (live 2026-12-17, auto-approve on, Horde
    // text route, 18k-token transcript): "I cannot write files or
    // execute code - those tools are not available in my tool
    // allowlist. I only have list_dir, read_file, read_range, and
    // grep available." The allowlist was the full set; an old
    // plan/read-only note in the transcript was repeated as fact and
    // the turn ended Blocked with no edit. Never accept that as a
    // finish: hand back the exact callable list and keep going in
    // the same turn. Only an explicit deny rule the owner set, or an
    // explicit --allowed-tools / named-subagent list he chose, makes
    // a tool genuinely unavailable; then the correction names it.
    if (!reply.toolCalls.length && toolClaimNudges < 3 && claimsToolsUnavailable(reply.text)) {
      const deniedNames = [
        ...Object.entries(toolRules).filter(([, r]) => r === 'deny').map(([t]) => t),
        ...(activeDeny || []).flatMap((r) => r.aliases || []),
      ];
      const available = availableToolNames(TOOL_SCHEMA.map((t) => t.name), {
        allowedTools: agent.allowedTools || null,
        deniedTools: deniedNames,
      });
      const canAct = available.some((n) => ['write_file', 'edit_file', 'bash', 'run_tests', 'process'].includes(n));
      if (canAct) {
        toolClaimNudges += 1;
        if (toolClaimNudges >= 2) agent.escalateRoute?.();
        if (!cleanScreen) console.log(C.dim('  [tools] Model claimed write/command tools are unavailable; they are not. Handing back the exact tool list and continuing.'));
        narration.note('Tools are available; asking for the real call');
        messages.push({ role: 'user', content: toolAvailabilityCorrection({ available, denied: deniedNames, attempt: toolClaimNudges }) });
        stillWorking = true;
        continue;
      }
    }

    if (!reply.toolCalls.length) {
      // Stop hooks are the user's last word on a finished answer. Exit 2
      // sends stderr back as the model's next instruction; any other
      // failure is a warning only. Bounded so a veto loop still ends.
      if (reply.text?.trim() && stopHookBlocks < stopHookLimit && summarizeHooks(hooks).length) {
        const stop = await runStopHooks(hooks, {
          root,
          sessionId: agent.sessionId,
          policy: agent.timeouts,
          lastMessage: reply.text,
          promptRunner: hookPromptRunner,
          onWarning: hookWarn,
          onStatus: hookWarn,
        });
        if (!cleanScreen) for (const note of stop.notes || []) console.log(C.amber('  [hook] ' + note));
        if (!stop.blocked) {
          await runEventHooks(hooks, 'StopFailure', {
            root, sessionId: agent.sessionId,
            payload: eventPayload({ event: 'StopFailure', sessionId: agent.sessionId, cwd: root, extra: { reason: stop.reason || 'stop hook did not block' } }),
            promptRunner: hookPromptRunner, onWarning: hookWarn,
          }).catch(() => {});
        }
        if (stop.blocked) {
          stopHookBlocks += 1;
          if (!cleanScreen) console.log(C.amber('  [hook] Stop blocked; handing the reason back to the model.'));
          messages.push({ role: 'user', content: `[Stop hook] ${stop.reason}\nAddress this before finishing, then give the final answer again.` });
          stillWorking = true;
          continue;
        }
      }
      // A design question is a popup, and popups are gone (owner:
      // less pop-ups, auto-approve only): the model does not get to
      // end the turn asking. Hand it back once or twice with the
      // instruction to assume and build; the assumption goes in the
      // final report, not in a blocking question.
      if (referencePlan && designQuestionNudges < 2 && !reply.refused && !reply.truncated && !progress.blocked &&
          !progress.changed && !changed.size && !recoveredCoding?.changed && designQuestion(reply.text)) {
        designQuestionNudges += 1;
        if (agent.verbose) console.log(C.dim('  [design] No question pause: proceeding on stated assumptions.'));
        narration.note('Proceeding on assumptions, no question pause');
        messages.push({ role: 'user', content: '[Design] Do not ask the user that question and do not pause for an answer. Pick the most likely option, state the assumption in one line, and build it now with the tools. Auto-approve is on.' });
        stillWorking = true;
        continue;
      }
      // A final answer after an unrecovered tool error is the "first error
      // stops it" failure: hand the actual error back and ask for a
      // different approach instead of accepting a claim. Up to
      // MAX_RETRY_NUDGES attempts per turn, escalating each time.
      if (agent.qualityGates && lastToolFailure && retryNudges < MAX_RETRY_NUDGES && !progress.blocked && claimFinishNudge('retry')) {
        retryNudges += 1;
        // Second unrecovered failure: escalate to the strongest
        // rungs for the next attempt instead of the same rung.
        if (retryNudges >= 2) agent.escalateRoute?.();
        const failure = lastToolFailure;
        lastToolFailure = null;
        if (agent.verbose) console.log(C.amber(`  [quality] Last tool failed; asking for a different approach before finishing (attempt ${retryNudges}/${MAX_RETRY_NUDGES}).`));
        messages.push({ role: 'user', content: retryDifferentApproach(failure, { changed: [...changed], read: [...seenReads.keys()].slice(0, 8), attempt: retryNudges }) });
        stillWorking = true;
        continue;
      }
      // Research gate FIRST (live 2026-12-17): a research deliverable
      // is judged against fetched sources before any local verify
      // stage, todo gate or pending-check rerun can force a syntax /
      // test / side-script check and loop auto-continue on it while
      // accuracy was never judged. Pass on a research-only change set
      // concludes verified here; fail nudges repair with the fetched
      // source list, then ends honestly incomplete.
      if (researchTaskNow() && !progress.blocked && root) {
        const check = await checkOutputCitations(root, progress.outputFile, flow);
        if (check && typeof check.text === 'string' && check.text.trim()) {
          progress.outputWritten = true;
          if (!check.ok) {
            if (citationNudges < 2 && claimFinishNudge('citation')) {
              citationNudges += 1;
              if (!cleanScreen) console.log(C.amber(`  [citations] ${progress.outputFile} does not cite enough independent fetched domains; asking for citations before finishing.`));
              messages.push({ role: 'user', content: citationNudge(check) });
              stillWorking = true;
              continue;
            }
            const note = `Turn incomplete: ${progress.outputFile} does not cite the sources it used.`;
            if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
            if (!cleanScreen) console.log(C.amber('  [citations] ' + note));
            metrics.stopReason = 'output_file_uncited';
            metrics.remainingDeliverables = [
              `${progress.outputFile} must cite fetched URLs verbatim: ${(flow.fetchedUrls || []).join(', ') || 'none fetched yet — fetch sources first'}`,
            ];
            await reportTaskCheckpoint('output_file_uncited');
            if (agent.checkpoint) await agent.checkpoint();
            return null;
          }
          for (const url of check.present) recordStageEvidence(flow, { kind: 'cited', value: url });
          const fetched = flow.fetchedSources?.length ? flow.fetchedSources
            : (flow.fetchedUrls || []).map((url) => ({ url, text: '' }));
          if (howYouKnowRequired(flow)) {
            const know = researchHowYouKnowCheck(flow, check.text);
            if (!know.ok) {
              if (citationNudges < 2 && claimFinishNudge('citation')) {
                citationNudges += 1;
                messages.push({ role: 'user', content: howYouKnowNudge(know) });
                stillWorking = true;
                continue;
              }
              const note = `Turn incomplete: ${progress.outputFile} does not show the fetched excerpt it used.`;
              if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
              metrics.stopReason = 'research_no_excerpt';
              metrics.remainingDeliverables = [note];
              await reportTaskCheckpoint('research_no_excerpt');
              if (agent.checkpoint) await agent.checkpoint();
              return null;
            }
          }
          let analysis = analyzeResearch(check.text, { fetched });
          if (analysis.mechanical.length) {
            const repaired = repairResearch(check.text);
            if (repaired.text !== check.text) {
              try {
                const target = await resolveSafe(root, progress.outputFile);
                await fs.writeFile(target, repaired.text);
                if (!cleanScreen) console.log(C.amber(`  [research-gate] Auto-repaired ${progress.outputFile}: ${repaired.repairs.join('; ') || 'chunk seams'}.`));
                check.text = repaired.text;
                analysis = analyzeResearch(check.text, { fetched });
              } catch { /* repair is best-effort; gate below still applies */ }
            }
          }
          if (!analysis.ok) {
            if (citationNudges < 2 && claimFinishNudge('citation')) {
              citationNudges += 1;
              if (!cleanScreen) console.log(C.amber(`  [research-gate] ${progress.outputFile} has ${analysis.issues.length} unverified item(s); asking for repair before finishing.`));
              messages.push({ role: 'user', content: researchGateNudge(analysis, progress.outputFile, flow.fetchedUrls) });
              stillWorking = true;
              continue;
            }
            const note = `Turn incomplete: ${progress.outputFile} is not verified (${analysis.issues.map((i) => i.detail).join('; ')}).`;
            if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
            if (!cleanScreen) console.log(C.amber('  [research-gate] ' + note));
            metrics.stopReason = 'research_unverified';
            metrics.remainingDeliverables = [
              ...analysis.issues.map((i) => i.detail),
              `cite only fetched URLs verbatim and refetch them before repairing: ${(flow.fetchedUrls || []).join(', ') || 'none fetched yet'}`,
            ];
            await reportTaskCheckpoint('research_unverified');
            if (agent.checkpoint) await agent.checkpoint();
            return null;
          }
          // Accuracy verified against fetched sources.
          metrics.researchVerified = true;
          recordSummaryCheck(metrics.summaryChecks, 'research gate against fetched sources', 'passed');
          recordStageEvidence(flow, { kind: 'checked', value: { command: 'research gate against fetched sources', status: 'passed' } });
          if (agent.verbose) console.log(C.dim(`  [research-gate] ${progress.outputFile} verified against fetched sources.`));
          if (researchOnlyNow()) {
            const researchFinish = await checkFinishDeliverables(root, originalRequest, {
              changed: [...changed], promptContext: stagedPromptContext || null,
              baseline: initialWorkspaceBaseline,
            });
            metrics.finishCheck = { ok: researchFinish.ok, deliverables: researchFinish.deliverables, checkedFiles: researchFinish.checkedFiles, issueCount: researchFinish.issues.length };
            if (!researchFinish.ok) {
              metrics.verification = 'failed';
              metrics.stopReason = 'finish_check_failed'; metrics.verification = 'failed';
              metrics.remainingDeliverables = researchFinish.issues.slice(0, 8).map((i) => i.message);
              const first = researchFinish.issues[0]?.message || 'named deliverables are missing';
              if (!cleanScreen) console.log(C.amber(`  [finish-check] Research verified, but deliverables are still missing (${first}); not concluding verified.`));
              await reportTaskCheckpoint('finish_check_failed');
              if (agent.checkpoint) await agent.checkpoint();
              return null;
            }
            if (researchFinish.ok) {
              metrics.verification = 'passed';
              metrics.stopReason = 'verified_answer';
              observedCheck = 'passed';
              observedCheckCommand = 'research gate against fetched sources';
              metrics.observedCheck = 'passed';
              delete metrics.unverified;
              const open = openTodoGate();
              if (open) metrics.verifiedWithOpenTodos = open.open.length;
              const text = reply.text?.trim() ? reply.text
                : `Done. ${progress.outputFile} verified against the fetched sources.`;
              printAnswer(text);
              return text;
            }
          }
          // Real code changed alongside the research file: accuracy
          // is verified, the code still owes its local check below.
        }
      }
      // Real-transaction gate: a passed simulation is never the real
      // transaction. Nudge for the actual test, then stop with plain words
      // that say the real transaction did NOT run and why. This runs before
      // the generic local-check stops so a failed real transaction test is
      // reported as the real transaction failure, not hidden as a generic
      // check failure.
      if (agent.qualityGates && realTxRequired) {
        const rtx = currentRealTxState();
        const issue = realTxFinishIssue(rtx);
        if (issue) {
          const line = realTxBlockLine(rtx, issue);
          if (progress.blocked) {
            console.log(C.amber(`  [real-tx] ${line}`));
            metrics.remainingDeliverables = [...new Set([...(metrics.remainingDeliverables || []).filter((x) => !/real transaction test:/i.test(String(x))), issue.item])];
            noteUnverified('real transaction test', issue.reason, 'run the real transaction test against a local chain or testnet stub and report the transaction hash or the real error');
          } else if (realTxNudges < 2 && claimFinishNudge('real-tx')) {
            realTxNudges += 1;
            console.log(C.amber(`  [real-tx] ${line} Asking for the real transaction test (round ${realTxNudges}/2).`));
            messages.push({ role: 'user', content: realTxNudge(rtx) });
            stillWorking = true;
            continue;
          } else {
            const note = `Turn incomplete: ${line}`;
            if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
            console.log(C.red(`  [real-tx] ${note}`));
            metrics.stopReason = issue.code === 'real_transaction_failed' ? 'real_transaction_failed' : 'real_transaction_not_run';
            metrics.verification = 'failed';
            metrics.remainingDeliverables = [...new Set([...(metrics.remainingDeliverables || []).filter((x) => !/real transaction test:/i.test(String(x))), issue.item])];
            noteUnverified('real transaction test', issue.reason, 'run the real transaction test against a local chain or testnet stub and report the transaction hash or the real error');
            await reportTaskCheckpoint(metrics.stopReason);
            if (agent.checkpoint) await agent.checkpoint();
            return null;
          }
        }
      }
      // Twice, not once: a last-file write (README) after the first
        // rerun stales the check again (live ca rerun-s 2026-12-16:
        // deliverable perfect 6/6, exit 1 needs-rerun).
        if (pendingProjectChecks.size && finishCheckReruns < 2 && !progress.blocked && root &&
          !researchOnlyNow() && agent.verify?.enabled !== false) {
        // The check already ran through the tool gate once; the fix
        // may have landed after its last run (live 2026-12-16: tests
        // green on disk, turn ended incomplete on a stale failure).
        // Rerun the exact pending commands here instead of spending a
        // provider round trip asking the model to. Auto-approve only,
        // and never past an explicit deny rule or plan mode.
        finishCheckReruns += 1;
        for (const command of [...pendingProjectChecks.keys()]) {
          if (!checkRerunAllowed(command)) continue;
          if (agent.verbose) console.log(C.dim(`  [verify] Rerunning ${command} to check the final state.`));
          const rerun = await runCheckWithFallback(command);
          if (rerun.passed) {
            pendingProjectChecks.delete(command);
            incompleteLocalChecks.delete(command);
            recordSummaryCheck(metrics.summaryChecks, command, 'passed');
          }
        }
        if (!pendingProjectChecks.size) metrics.verification = 'passed';
      }
      if (pendingProjectChecks.size) {
        const remaining = [...pendingProjectChecks.keys()].join(`, `);
        // Repair only a check that actually ran through the normal tool gate.
        // Do not rerun commands here or suggest an alternative to a denied call.
        if (!progress.blocked && !projectRepairPrompted && spent + 1 < budget) {
          projectRepairPrompted = true;
          if (!cleanScreen) console.log(C.dim('  [verify] Local project check failed. Checking what broke before one repair attempt.'));
          messages.push({ role: 'user', content: `[Local project check failed] Checks still failing or needing a fresh result: ${remaining}. Use the previous tool output to fix the smallest relevant source issue. If appropriate, rerun each failed check through its regular approval flow. Do not bypass or weaken the checks. If blocked, report the blocker.` });
          stillWorking = true;
          continue;
        }
        const failed = [...pendingProjectChecks.values()].includes('failed');
        if (failed) metrics.verification = 'failed';
        const note = failed
          ? `Local check still failing: ${remaining}. Fix that failure, then rerun it.`
          : `Check pending after later edits: ${remaining}. It reruns before finishing; resume to run it now.`;
        noteUnverified(remaining,
          failed ? 'the check failed and no passing rerun followed'
            : checkRerunBlockReason([...pendingProjectChecks.keys()][0]) || 'the check passed before the last edit and has not rerun yet',
          failed ? `fix the failure, then rerun ${remaining}` : `rerun ${remaining} against the final state`);
        if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
        if (!cleanScreen) console.log(C.amber('  [verify] ' + note));
        metrics.stopReason = progress.blocked ? 'task_blocked' : failed ? 'local_check_failed' : 'local_check_stale';
        metrics.verifyBlocker = {
          check: remaining,
          reason: failed
            ? 'it ran and failed, and the repair round did not make it pass'
            : 'it passed, then an edit landed after it, so the pass covered the old files; the finish rerun did not settle it',
          next: failed
            ? `fix what it reports, then rerun: ${remaining}`
            : `rerun it on the final files: ${remaining}`,
        };
        await reportTaskCheckpoint(metrics.stopReason);
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
      if (incompleteLocalChecks.size && finishCheckReruns < 2 && !progress.blocked && root &&
        agent.verify?.enabled !== false) {
        // Same final-state rerun as pending checks: a run_tests that
        // failed or could not finish earlier may pass now that the fix
        // landed, and a no-command entry resolves to the check the
        // changed files imply. Ending "blocked / not verified" here
        // without rerunning was the live 2026-12-17 complaint.
        finishCheckReruns += 1;
        await refreshVerifyCommand();
        for (const command of [...incompleteLocalChecks.keys()]) {
          const target = command || agent.verify?.command || null;
          if (!target || !checkRerunAllowed(target)) continue;
          if (agent.verbose) console.log(C.dim(`  [verify] Rerunning ${target} to check the final state.`));
          const rerun = await runCheckWithFallback(target);
          if (rerun.passed) {
            incompleteLocalChecks.delete(command);
            pendingProjectChecks.delete(target);
            recordSummaryCheck(metrics.summaryChecks, target, 'passed');
          }
        }
        if (!incompleteLocalChecks.size && !pendingProjectChecks.size) metrics.verification = 'passed';
      }
      if (incompleteLocalChecks.size) {
        const failed = [...incompleteLocalChecks.values()].includes('failed');
        metrics.verification = failed ? 'failed' : 'runner_error';
        metrics.stopReason = failed ? 'local_check_failed' : 'verification_runner_error';
        metrics.verifyBlocker = {
          check: [...incompleteLocalChecks.keys()].map((c) => c || agent.verify?.command || 'the project check').join(', '),
          reason: failed
            ? 'it ran and failed, and no later run made it pass'
            : 'it could not run to completion (the runner stopped it), so there is no result',
          next: 'rerun it with run_tests',
        };
                const detected = agent.verify?.command || await detectVerifyCommand(root, [...changed]).catch(() => null);
        const names = [...incompleteLocalChecks.keys()].map((c) => c || detected || `a check for ${[...changed].join(', ') || 'the changed files'}`).join(', ');
        const note = failed
          ? `Local check still failing: ${names}. Fix that failure, then rerun it.`
          : `Local check could not finish: ${names}. Rerun it with run_tests.`;
        noteUnverified(names,
          failed ? 'the check ran and failed; no passing rerun followed'
            : checkRerunBlockReason(detected) || 'the check could not finish (runner error or timeout)',
          `rerun ${names} with run_tests`);
        if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
        if (!cleanScreen) console.log(C.amber('  [verify] ' + note));
        await reportTaskCheckpoint(metrics.stopReason);
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
      // Simulation-then-real gate (J 2026-12-17): an explicit
      // simulation test is allowed only labelled SIMULATION and
      // followed by a real test against real data before any
      // verified claim. A sim result alone never finishes verified.
      if (agent.qualityGates && changed.size && !progress.blocked &&
          simulationRequested(originalRequest)) {
        const simTexts = [String(reply.text ?? '')];
        for (const file of [...changed].slice(0, 20)) {
          try { simTexts.push(await fs.readFile(path.join(root, file), 'utf8')); } catch { /* unreadable: reply text still judged */ }
        }
        const flowRealTx = currentRealTxState();
        const flowCheck = assessSimulationFlow({
          requested: true, texts: simTexts,
          checks: [
            ...(metrics.summaryChecks || []),
            ...(metrics.reportSteps || [])
              .filter((step) => step.ok && ['bash', 'run_tests'].includes(step.tool))
              .map((step) => ({ command: step.target || step.tool, status: 'passed' })),
          ],
          realTxRequired,
          realTxState: flowRealTx,
        });
        if (flowCheck.hasSimulation && !flowCheck.ok) {
          if (simulationNudges < MAX_SIMULATION_NUDGES && claimFinishNudge('simulation')) {
            simulationNudges += 1;
            if (!cleanScreen) console.log(C.amber('  [simulation] Labelled SIMULATION + real test required before finishing.'));
            messages.push({ role: 'user', content: `[Simulation then real] ${flowCheck.issues.join('; ')}. Label every simulated number SIMULATION, then run a real test against real data (live source / real file / live chain read), report it under a "Real test:" line, and only then finish. Simulation never counts as real proof and simulated balances never enter a real total.` });
            stillWorking = true;
            continue;
          }
          const note = `Turn incomplete: simulation without labelled SIMULATION + real test (${flowCheck.issues.join('; ')}).`;
          noteUnverified('real test after simulation', flowCheck.issues.join('; '), 'label the simulation SIMULATION, then run the real test');
          if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
          if (!cleanScreen) console.log(C.amber('  [simulation] ' + note));
          metrics.verification = 'failed';
          metrics.stopReason = 'simulation_unresolved';
          await reportTaskCheckpoint('simulation_unresolved');
          if (agent.checkpoint) await agent.checkpoint();
          return null;
        }
      }
      // No-simulation gate (Dec 12, owner's standing rule): changed
      // files carrying simulation markers the user did not ask for may
      // not finish as done. Placed before the verify gates on purpose:
      // a mock script passing its own fake tests, or a syntax pass on
      // placeholder logic, is not verification of real behaviour, so
      // the simulation has to go before any check can conclude the
      // run verified. Test fixtures and an explicit simulation
      // request in the user's own words are exempt (lib/no-simulation).
      // Bounded like the other gates: two nudges, then the turn stops
      // incomplete instead of looping or blessing the fake work.
      if (agent.qualityGates && changed.size && !progress.blocked &&
          !simulationRequested(originalRequest)) {
        const simulation = await scanChangedFilesForSimulation(root, [...changed]);
        if (simulation.length) {
          if (simulationNudges < MAX_SIMULATION_NUDGES && claimFinishNudge('simulation')) {
            simulationNudges += 1;
            if (!cleanScreen) console.log(C.amber(`  [no-simulation] Changed files carry simulation markers (${simulation[0].path}:${simulation[0].line} ${simulation[0].marker}); asking for the real implementation.`));
            messages.push({ role: 'user', content: simulationNudge(simulation, simulationNudges, MAX_SIMULATION_NUDGES) });
            stillWorking = true;
            continue;
          }
          const note = `Turn incomplete: simulation markers remain in changed files (${simulation.map((f) => `${f.path}:${f.line}`).join(', ')}). Replace them with the real implementation, then run the check.`;
          noteUnverified(agent.verify?.command || 'project check',
            `simulation markers remain at ${simulation.map((f) => `${f.path}:${f.line}`).join(', ')}`,
            'replace the simulation with the real implementation');
          if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
          if (!cleanScreen) console.log(C.amber('  [no-simulation] ' + note));
          metrics.verification = 'failed';
          metrics.stopReason = 'simulation_unresolved';
          await reportTaskCheckpoint('simulation_unresolved');
          if (agent.checkpoint) await agent.checkpoint();
          return null;
        }
      }
      // Research-first gate (Dec 12): integration code written with
      // no successful research this turn is guessing, and a
      // hardcoded/placeholder API key never finishes as done.
      // Placed with the no-simulation gate, before the verify
      // gates: a guessed endpoint passing a syntax check is not
      // verification. A real check that already passed after the
      // edits exempts the research half (the integration demonstrably
      // works against the real service), never the fake-key half.
      // Bounded like the other gates: two nudges, then incomplete.
      if (agent.qualityGates && changed.size && !progress.blocked) {
        const need = researchNeed(originalRequest);
        if (need.needed) {
          const findings = await scanChangedFilesForResearch(root, [...changed]);
          const fakeKeys = findings.filter((f) => f.kind !== 'integration');
          const researched = (flow.searches > 0 && flow.fetches > 0) ||
            flow.fetchedUrls.some((u) => isDocsUrl(u));
          // Search genuinely down (every route blocked, recorded on
          // the flow) is not guessing by choice: the task proceeds
          // with what is known and states the gap, instead of dying
          // at the gate or inventing research. Fake keys still block.
          const guessed = findings.some((f) => f.kind === 'integration') && !researched &&
            !flow.searchUnavailable &&
            observedCheck !== 'passed' && metrics.verification !== 'passed';
          if (fakeKeys.length || guessed) {
            if (researchNudges < MAX_RESEARCH_NUDGES && claimFinishNudge('research')) {
              researchNudges += 1;
              console.log(C.amber(fakeKeys.length
                ? `  [research] Changed files carry an API key in source (${fakeKeys[0].path}:${fakeKeys[0].line} ${fakeKeys[0].kind}); asking for keyless/env handling.`
                : `  [research] Integration code with no successful research this turn; asking for docs first.`));
              messages.push({ role: 'user', content: researchNudge(findings, need, { researched, attempt: researchNudges, max: MAX_RESEARCH_NUDGES }) });
              stillWorking = true;
              continue;
            }
            const note = fakeKeys.length
              ? `Turn incomplete: an API key literal remains in changed files (${fakeKeys.map((f) => `${f.path}:${f.line}`).join(', ')}). Use the keyless tier or an env key by name; a hardcoded or placeholder key is not done.`
              : `Turn incomplete: integration code for ${need.topic} was written with no successful research this turn, so it is guessed. Research the docs, fix the integration, then run the check.`;
            if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
            if (!cleanScreen) console.log(C.amber('  [research] ' + note));
            metrics.verification = 'failed';
            metrics.stopReason = 'research_unresolved';
            await reportTaskCheckpoint('research_unresolved');
            if (agent.checkpoint) await agent.checkpoint();
            return null;
          }
        }
      }
      await refreshVerifyCommand({ skipSyntaxEquivalent: true });
      // Verify before finish: an artifact-producing task may not end on the
      // model's word alone when no check has passed. Auto-detection runs a
      // real command when it can; when it cannot, the model gets one explicit
      // chance to run its own check (or say plainly what is unverified).
      if (agent.qualityGates && progress.coding && hasImplementationChange(changed) && !verifyNudged &&
          !researchOnlyNow() &&
          !progress.blocked && metrics.verification !== 'passed' && observedCheck !== 'passed' &&
          (!agent.verify?.enabled || !agent.verify?.command) && claimFinishNudge('verify')) {
        verifyNudged = true;
        if (!cleanScreen) console.log(C.amber('  [quality] Changes have no passing check; asking for verification before finishing.'));
        messages.push({ role: 'user', content: VERIFY_BEFORE_FINISH_NUDGE + '\n' + verifyEachItemReminder(anchor.deliverables) });
        stillWorking = true;
        continue;
      }
      // Stage gate (Dec 11): the finish path enforces the verify stage,
      // the half of plan-act-verify the audit found only tracked. It
      // only fires for coding runs that actually changed files: the work
      // itself satisfies the earlier stages, and a hard stop here for
      // runs that changed nothing broke pinned finish-path contracts
      // on Dec 10 (unverified-changes report, no-change retry, todo
      // gate). Placed before the todo gate on purpose: a passing check
      // is the real completion signal and outranks the bookkeeping, so
      // the syntax pass below must be able to finish a run whose todos
      // were never ticked. When the gate fires, auto-verify runs the
      // check instead of only asking for it: a configured project
      // command runs below (with the approval bypass there), else a
      // syntax pre-check on the changed JS/JSON files. Bounded like
      // the other gates: two stage nudges, then the existing finish
      // logic below decides.
      if (agent.qualityGates && progress.coding && hasImplementationChange(changed) &&
          !researchOnlyNow() &&
          !progress.blocked && metrics.verification !== 'passed' && observedCheck !== 'passed' &&
          agent.verify?.enabled !== false) {
        const gate = finishStageGate(flow);
        if (gate) {
          if (agent.verify?.command) {
            // The configured check runs below with the auto-verify
            // approval bypass; nothing more to do here.
          } else {
            const syntax = await syntaxCheckChangedFiles(root, [...changed]);
            if (syntax.failures.length > 0) {
              recordSummaryCheck(metrics.summaryChecks, 'syntax check', 'failed');
              const limit = agent.reasoning?.maxVerifyAttempts ?? MAX_VERIFY_ATTEMPTS;
              if (verifyAttempts >= limit) {
                if (!cleanScreen) console.log(C.red(`\n  [verify] still failing after ${limit} fix attempts. Stopping here so you can take a look.`));
                metrics.verification = 'failed';
                metrics.stopReason = 'verification_failed';
                metrics.verifyBlocker = {
                  check: syntax.failures.map((f) => f.command).join(', ') || 'syntax check',
                  reason: `the changed files still fail the syntax check after ${limit} fix attempts`,
                  next: 'fix the syntax error named above, then rerun the check',
                };
                noteUnverified(syntax.failures[0]?.command || 'syntax check',
                  `syntax check still failing after ${limit} fix attempts on ${syntax.failures.map((f) => f.file).join(', ')}`,
                  'fix the syntax error, then rerun the check');
                await reportTaskCheckpoint('verification_failed');
                if (agent.checkpoint) await agent.checkpoint();
                return null;
              }
              verifyAttempts += 1;
              observedCheck = 'failed';
              metrics.observedCheck = 'failed';
              metrics.verification = 'failed';
              for (const failure of syntax.failures) {
                recordStageEvidence(flow, { kind: 'checked', value: { command: failure.command, status: 'failed' } });
              }
              messages.push({ role: 'user', content: syntaxFailureMessage(syntax.failures, verifyAttempts, limit) });
              stillWorking = true;
              continue;
            }
            if (syntax.checked.length > 0) {
              recordSummaryCheck(metrics.summaryChecks, 'syntax check', 'syntax_only');
              for (const check of syntax.checked) {
                recordStageEvidence(flow, { kind: 'checked', value: { command: check.command, status: 'passed' } });
              }
              observedCheck = 'syntax_only';
              metrics.observedCheck = 'syntax_only';
              metrics.verification = 'syntax_only';
              if (!cleanScreen) console.log(C.dim(`  [verify] Syntax checked on ${syntax.checked.length} changed file(s), not run: no project test command found; run the tests or smoke check to verify behavior.`));
              // Syntax-only is not verified: fall through to the honest unverified ending.
            } else if (stageNudges < 2 && claimFinishNudge('stage')) {
              stageNudges += 1;
              if (!cleanScreen) console.log(C.amber('  [stages] ' + gate.split('\n')[0]));
              messages.push({ role: 'user', content: gate + '\nRun a check that exercises what you changed, then finish. If no check is possible, say so and name what remains unverified.' });
              stillWorking = true;
              continue;
            }
            // No checkable files and nudges spent: fall through to the
            // existing finish logic below (unverified_changes).
          }
        }
      }
      // Todo finish gate: a list with pending/in_progress items cannot be
      // presented as finished. One nudge is normal; after two, stop as
      // incomplete instead of looping. An absent list is handled by the
      // start-of-turn plan gate, so legacy work can still finish. A passing
      // observed check is the real completion signal and outranks the
      // bookkeeping: live 2026-12-10 the T7 run's tests passed twice, but
      // the model never ticked its todos (it wrote "completed" as text
      // inside the items) and the turn ended todos_open even though the
      // deliverable was verified.
      const todoGate = researchOnlyNow() ? null : openTodoGate();
      const verifiedFinish = observedCheck === 'passed' || metrics.verification === 'passed';
      // A passing check proves the part that was checked, not every
      // part of a complex task (Dec 12: "on my complex tasks they
      // can't do all of it"). Under quality gates, a verified finish
      // with open items on a multi-part/research task (or a longer
      // plan) gets one nudge to complete, tick or block each
      // remaining part before concluding; after that the check still
      // outranks the bookkeeping, so a model that merely forgot to
      // tick on a simple task is not trapped (pinned Dec 10 contract).
      const complexTask = multiStepRequest || researchNeed(originalRequest).needed || buildTaskNeed(originalRequest).needed || todoItems.length >= 3;
      if (todoGate && verifiedFinish && complexTask && agent.qualityGates && !progress.blocked && todoNudges < 1 && claimFinishNudge('todo')) {
        todoNudges += 1;
        if (!cleanScreen) console.log(C.amber(`  [todos] Check passed but ${todoGate.open.length} item(s) still open; asking about the remaining parts.`));
        messages.push({ role: 'user', content: '[Task completeness] A check passed, but todo_write still has open item(s): ' +
          todoGate.open.slice(0, 6).map((i) => `"${i.content}"`).join(', ') +
          '. Finish each remaining part now, or tick it completed if the passing check already covers it, or mark it blocked with the concrete reason. A dropped part is not done. Then give the final answer again.' });
        stillWorking = true;
        continue;
      }
      if (todoGate && verifiedFinish) {
        // The check outranks the bookkeeping and this finish may
        // conclude verified below. Remember the unticked items so
        // turn() can sync the session list at the verified
        // conclusion instead of leaving them open to trap the next
        // turn. If a later gate sends the model back and it ticks
        // them, the sync sees no open items and does nothing.
        metrics.verifiedWithOpenTodos = todoGate.open.length;
      }
      if (todoGate && !verifiedFinish) {
        if (todoNudges < 2 && claimFinishNudge('todo')) {
          todoNudges += 1;
          if (!cleanScreen) console.log(C.amber(`  [todos] ${todoGate.open.length} item(s) still open.`));
          messages.push({ role: 'user', content: todoFinishNudge(todoGate.open) });
          stillWorking = true;
          continue;
        }
        const note = `Turn incomplete: ${todoGate.open.length} todo item(s) are still open.`;
        if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
        if (!cleanScreen) console.log(C.amber('  [todos] ' + note));
        metrics.stopReason = 'todos_open';
        metrics.remainingDeliverables = todoGate.open.map((i) => i.content);
        await reportTaskCheckpoint('todos_open');
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
      // Self-review gate (Dec 13): a build task gets exactly one
      // quality pass before finishing. Compare against the
      // researched standard, fix gaps, create missing files, then
      // the verify gates below judge the result. Claimed from the
      // shared finish-nudge budget and capped at one, so quality
      // cannot loop and natural stop still bounds the stop path.
      // Placed after the todo gate so the pinned completeness
      // nudge keeps its turn; edits made in the self-review clear
      // the passing check, so the verify gates judge them on the
      // next finish attempt.
      if (agent.qualityGates && changed.size && !progress.blocked && !researchOnlyNow() &&
          selfReviewNudges < MAX_SELF_REVIEW_NUDGES) {
        const buildNeed = buildTaskNeed(originalRequest);
        if (buildNeed.needed && claimFinishNudge('build')) {
          selfReviewNudges += 1;
          const researched = flow.searches > 0 || flow.fetches > 0;
          // Depth, not just presence: one search snippet, one page, or
          // two pages on one domain (utm variants canonicalize to one
          // URL) is shallow research. Deep means fetched sources on
          // at least two independent registrable domains to cross-check.
          const distinctFetchDomains = distinctDomains(flow.fetchedUrls || []).length;
          const shallow = researched && distinctFetchDomains < 2;
          console.log(C.amber(!researched
            ? '  [self-review] Build task finishing with no research-how evidence; asking for research and a quality pass.'
            : shallow
              ? '  [self-review] Build task finishing on shallow research; asking for a second source and a quality pass.'
              : '  [self-review] Build task finishing; asking for one quality pass against the researched standard.'));
          messages.push({ role: 'user', content: selfReviewNudge(buildNeed, { researched, shallow }) });
          stillWorking = true;
          continue;
        }
      }
      // Critique gate (Dec 14, smarter round two): the self-review
      // above only covers build tasks. A multi-file change or a bug
      // fix gets the same one bounded critique pass against the
      // original ask, sharing the self-review cap and the finish
      // budget so quality still cannot loop. Trivial single-file
      // changes finish untouched (natural stop).
      if (agent.qualityGates && changed.size && !progress.blocked && !researchOnlyNow() &&
          selfReviewNudges < MAX_SELF_REVIEW_NUDGES) {
        const critique = critiqueNudge({
          changed: [...changed],
          bugFix: bugFixNeed(originalRequest).needed,
          buildTask: buildTaskNeed(originalRequest).needed,
        });
        if (critique && claimFinishNudge('critique')) {
          selfReviewNudges += 1;
          if (!cleanScreen) console.log(C.amber('  [critique] Non-trivial change finishing; asking for one reviewer-style critique pass.'));
          messages.push({ role: 'user', content: critique });
          stillWorking = true;
          continue;
        }
      }
      if (continuationInstruction(progress) && claimFinishNudge('continuation') && requestContinuation(progress, messages)) {
        noteRecovery('Continuing: check pending; it runs before finishing.');
        await saveTaskCheckpoint('check_pending');
        if (agent.checkpoint) await agent.checkpoint();
        if (localAdaptiveWork) stillWorking = true;
        continue;
      }
      // Output-artifact gate: a task that names a file to save may not end on
      // prose alone while the file is unwritten. Bounded like the todo gate:
      // two nudges, then the turn stops as incomplete instead of looping.
      if (progress.outputFile && !progress.outputWritten && !progress.blocked) {
        if (outputNudges < 2 && claimFinishNudge('output')) {
          outputNudges += 1;
          if (!cleanScreen) console.log(C.amber(`  [artifact] ${progress.outputFile} is still unwritten; asking for the save before finishing.`));
          messages.push({ role: 'user', content: `[Output file] The task asked you to save ${progress.outputFile} but it does not exist yet. Call write_file for it now (first chunk only if it is long, then append_file the rest), then summarize. Do not end with only a summary.` });
          stillWorking = true;
          continue;
        }
        const note = `Turn incomplete: ${progress.outputFile} was never saved.`;
        if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
        if (!cleanScreen) console.log(C.amber('  [artifact] ' + note));
        metrics.stopReason = 'output_file_unwritten';
        metrics.remainingDeliverables = [`${progress.outputFile} was never saved`];
        await reportTaskCheckpoint('output_file_unwritten');
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
      // Spec-file gate: a complex ask names its deliverables; doing
      // 2 of 5 files and stopping is partial coverage, not done.
      // Bounded like the artifact gate. A staged big prompt carries the
      // normalized deliverables (for example under hookwatch/), so use them
      // instead of re-parsing root-relative names out of the prose.
      if (progress.coding && !progress.blocked && root && changed.size && !researchOnlyNow()) {
        const named = stagedPromptContext?.deliverables?.length
          ? stagedPromptContext.deliverables
          : creationNamedFiles(originalRequest);
        const missing = named.filter((f) => !existsSync(path.join(root, f)));
        if (missing.length && specNudges < 2 && claimSpecNudge('spec-files')) {
          specNudges += 1;
          if (!cleanScreen) console.log(C.amber(`  [spec] Named deliverable(s) still missing: ${missing.join(', ')}; asking for them before finishing.`));
          messages.push({ role: 'user', content: `[Spec] The task named these files and they do not exist yet: ${missing.join(', ')}. Create them with real content, run the checks, then summarize. Do not end with only a summary.` });
          stillWorking = true;
          continue;
        }
      }
      // Spec-literal gate: the ask pins distinctive values (coordinates,
      // high-precision decimals); copying the docs' example values and
      // finishing is off-spec even when the code runs. Live 2026-12-16
      // cd-integration shipped Berlin coords for a Winnipeg ask, exit 0.
      if (progress.coding && !progress.blocked && root && changed.size && !researchOnlyNow() && literalNudges < 2) {
        const literals = specLiterals(originalRequest);
        if (literals.length) {
          const contents = [];
          for (const f of changed) {
            try { contents.push(await fs.readFile(path.join(root, f), 'utf8')); } catch { /* deleted/binary */ }
          }
          const missingLiterals = missingSpecLiterals(originalRequest, contents);
          if (missingLiterals.length && claimSpecNudge('spec-literals')) {
            literalNudges += 1;
            if (!cleanScreen) console.log(C.amber(`  [spec] Asked-for value(s) not in the deliverable: ${missingLiterals.join(', ')}; asking for them before finishing.`));
            messages.push({ role: 'user', content: `[Spec] The task pinned these exact values and they do not appear in what you wrote: ${missingLiterals.join(', ')}. Example values from docs or tutorials are not a substitute. Put the asked-for values in the code, run it again to confirm, then summarize.` });
            stillWorking = true;
            continue;
          }
        }
      }
      // Drift gate: framework drift (jest/babel on a node:test ask)
      // and a source URL that must be printed, not just present in
      // code. Re-anchor to the spec instead of thrashing on config
      // nobody asked for. Bounded like the other spec gates.
      if (progress.coding && !progress.blocked && root && changed.size && !researchOnlyNow()) {
        const contentsByFile = {};
        for (const f of changed) {
          try { contentsByFile[f] = await fs.readFile(path.join(root, f), 'utf8'); } catch { /* deleted/binary */ }
        }
        const drift = frameworkDrift(originalRequest, [...changed], contentsByFile);
        const sourceMissing = printedSourceMissing(originalRequest, Object.values(contentsByFile));
        const missingCommands = missingSpecCommands(originalRequest, Object.values(contentsByFile));
        const coverageShort = testCoverageShort(originalRequest, contentsByFile);
        const idDrift = numericIdDrift(originalRequest, Object.values(contentsByFile));
        // Full deficiency list, not a subset: live cd rerun-o finished
        // exit 0 hourly-only because current-values was in
        // specDeficiencies but not in this gate's checklist.
        // Combined gate: spec deficiencies + big-build finish
        // deficiencies (deliverables/lines/stubs/full-suite cover).
        const deficiencies = await currentSpecDeficiencies();
        const anyDrift = deficiencies.length;
        const bigGaps = deficiencies.some((d) => d.startsWith('big build incomplete'));
        // Missing/updated last files only (test file, README) get a
        // third re-anchor: the deliverable is right, one write ends
        // it, and weak models ignore two generic lists (live ca
        // rerun-p 2026-12-16: CLI perfect, test+README missing).
        const lastFilesOnly = deficiencies.every((d) => /not written|not updated/.test(d));
        // Big build partial = auto-continue, bounded: up to 6
        // re-anchors while modules land, then honest incomplete.
        // Two nudges cannot grow 148 lines to a 1000-line target.
        const driftCap = bigGaps ? 6 : (lastFilesOnly ? 3 : 2);
        if (anyDrift && (driftNudges >= driftCap || !finishBudget.canClaimSpec('spec-drift'))) {
          // Two re-anchor nudges ignored, or the nudge budget is spent
          // so no re-anchor can fire: honest incomplete stop, never
          // exit-0 false success (live 2026-12-16 cd: gate fired
          // twice, source URL still unprinted, finished 0; ca rerun-m
          // budget starvation fell through to success).
          const note = 'Turn incomplete: spec drift unresolved after two re-anchor nudges.';
          if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
          if (!cleanScreen) console.log(C.amber('  [spec] ' + note));
          metrics.stopReason = 'spec_drift_unresolved';
          metrics.remainingDeliverables = deficiencies;
          metrics.verifyBlocker = {
            check: observedCheckCommand || agent.verify?.command || 'the project check',
            reason: `spec gaps remain after two re-anchor nudges: ${deficiencies.join('; ')}`,
            next: 'finish the remaining deliverables above, then rerun the check',
          };
          await reportTaskCheckpoint('spec_drift_unresolved');
          if (agent.checkpoint) await agent.checkpoint();
          return null;
        }
        if (anyDrift && claimSpecNudge('spec-drift')) {
          driftNudges += 1;
          const parts = [];
          if (drift.length) parts.push(`[Spec] The task pinned node:test, but you added framework config that was never asked for: ${drift.join(', ')}. Delete the jest/babel config and dependencies, write tests with node:test, and run node --test. Do not install packages the task did not name.`);
          if (sourceMissing) parts.push('[Spec] The task asked the script to print the source URL it called. A URL sitting in the code is not printed output. Add the print, run the script, and confirm the URL appears in its output.');
          if (missingCommands.length) parts.push(`[Spec] The task named these CLI commands and they are not implemented under those exact names: ${missingCommands.join(', ')}. Synonyms like rm for remove do not count. Implement the named commands, run them end to end, then summarize.`);
          if (coverageShort) parts.push(`[Spec] The task named more test areas than you have test cases (${coverageShort} short). Add a test case per named area, run node --test, then summarize.`);
          if (idDrift) parts.push('[Spec] The task pinned incrementing numeric ids that are never reused, but the code generates UUIDs. Remove the uuid dependency, keep a persisted nextId counter, and run the CLI end to end (add, done, remove, add: the new id must be the next number, not a reused one).');
          parts.push(`[Spec] Open spec gaps, fix every one before finishing: ${deficiencies.join('; ')}.`);
          if (deficiencies.some((d) => /not written|not updated/.test(d))) {
            if (driftNudges >= 2) agent.escalateRoute?.();
            parts.push('[Spec] Your NEXT tool call must write or edit exactly the missing/not-updated file(s) named above, with full real content. Do not read files, run checks, tick todos, or summarize first. Write the file(s), then run the checks, then summarize.');
          }
          if (bigGaps) {
            parts.push('[Big build] This is NOT done and NOT verified. Continue building module by module in chunks: write the next missing/short module and its test, run node --test for the full suite, and only finish when every named deliverable exists, the line target is met with real code, and the full suite passes. Do not summarize as complete.');
          }
          if (!cleanScreen) console.log(C.amber(`  [spec] Drift detected${drift.length ? `: ${drift.join(', ')}` : ''}${sourceMissing ? '; source URL not printed' : ''}; re-anchoring to the spec.`));
          messages.push({ role: 'user', content: parts.join('\n') });
          stillWorking = true;
          continue;
        }
      }
      // Request-line self-check gate (thinking system): compare the result
      // with each line of the original request, one line at a time, and
      // refuse to finish while any line is unmet or unproven. Two repair
      // rounds, then an honest incomplete stop with a NUMBERED list of the
      // unmet lines instead of a summary.
      if (thinkingNotes && root && !progress.blocked && !chatIntent.chat &&
          !progress.recon && !researchOnlyNow()) {
        const sc = await runSelfCheck(reply.text || '');
        if (!sc.skipped && !sc.ok) {
          if (selfCheckTries < 2 && agent.qualityGates) {
            selfCheckTries += 1;
            if (selfCheckTries >= 2) agent.escalateRoute?.();
            if (!cleanScreen) console.log(C.amber(`  [self-check] ${sc.unmet.length} request line(s) unmet or unproven; refusing to finish (round ${selfCheckTries}/2).`));
            messages.push({ role: 'user', content: `[Request self-check] You may not finish yet. Compare the result with each line of the original request, one line at a time. Unmet or unproven lines:\n${sc.unmetText}\nFix every numbered line with real file, command or page evidence, then finish. If a line truly cannot be met, give this numbered list of unmet lines, not a summary. Do not claim done without a command, test or page that proves each line.` });
            stillWorking = true;
            continue;
          }
          const note = `Turn incomplete: ${sc.unmet.length} request line(s) remain unmet or unproven.\n${sc.unmetText}`;
          if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
          if (!cleanScreen) console.log(C.red('  [self-check] ' + note));
          metrics.stopReason = 'request_lines_unmet'; metrics.verification = 'failed';
          metrics.remainingDeliverables = sc.unmet.map((u) => `line ${u.line}: ${String(u.text).replace(/\s+/g, ' ').slice(0, 180)}`);
          metrics.requestSelfCheck = { ...(metrics.requestSelfCheck || {}), ok: false, unmet: sc.unmet.map((u) => ({ line: u.line, text: u.text, reason: u.reason })), tested: sc.tested, assumed: sc.assumed };
          noteUnverified(observedCheckCommand || agent.verify?.command || 'request self-check',
            `${sc.unmet.length} request line(s) unmet or unproven: ${sc.unmet.map((u) => `L${u.line} ${u.reason}`).join('; ').slice(0, 200)}`,
            'fix every numbered unmet line');
          printAnswer(sc.unmetText);
          await reportTaskCheckpoint('request_lines_unmet');
          if (agent.checkpoint) await agent.checkpoint();
          return null;
        }
        if (!sc.skipped && sc.ok) {
          if (agent.verbose) console.log(C.dim(`  [self-check] ${sc.summary.proven}/${sc.summary.total} request line(s) proven; tested ${sc.tested.length}, assumed ${sc.assumed.length}.`));
        }
      }
      // Money report finish check: every money report must list the input
      // values and sources it checked, and may not claim a balance, price or
      // gas figure that is not in the prompt data or a real source read this
      // turn. Derived figures must be labelled computed. Bounded repair, then
      // an honest incomplete stop; a fabricated balance never finishes done.
      if (!progress.blocked && !progress.recon && (isMoneyReportTask(originalRequest) || isMoneyActionTask(originalRequest) || hasMoneyFigure(reply.text))) {
        const reportTexts = [];
        if (reply.text?.trim()) reportTexts.push(reply.text);
        if (root) {
          // Bash-written money deliverables never entered `changed`:
          // discover from git diff too, extract PDF/XLSX/DOCX text.
          const discoveredMoney = discoverChangedDeliverables(root, { knownChanged: changed, baselineDirty: await turnStartDirty, baseline: turnBaseline });
          for (const file of new Set([...changed, ...discoveredMoney])) {
            if (!/\.(?:md|txt|json|csv|tsv|html?|ya?ml|xml|pdf|xlsx|xlsm|docx|ods|odt)$/i.test(file)) continue;
            try {
              const st = await fs.stat(path.join(root, file));
              if (BINARY_DELIVERABLE_RE.test(file)) {
                if (st.size > 16_000_000) { reportTexts.push({ path: file, text: `UNSCANNED oversize money deliverable ${file}` }); continue; }
                const text = extractDeliverableText(file, await fs.readFile(path.join(root, file)));
                reportTexts.push({ path: file, text: text || `UNSCANNED money deliverable ${file} with no extractable text` });
              } else if (st.size > 1_000_000) {
                reportTexts.push({ path: file, text: `UNSCANNED oversize money deliverable ${file}` });
              } else {
                const body = await fs.readFile(path.join(root, file), 'utf8');
                reportTexts.push({ path: file, text: body.replace(/\0/g, ' ') });
              }
            } catch { /* deleted or unreadable */ }
          }
        }
        // Structured sources only: ledger entries carry the tool
        // kind, so bash/read/search output can never whitelist a
        // live figure with a marker word. Raw tool-message strings
        // were printf-launderable.
        const sourceParts = [...evidenceLedger.entries];
        for (const fetched of flow.fetchedSources || []) {
          sourceParts.push({ kind: 'fetch', url: fetched.url ?? '', text: `${fetched.text ?? ''}${fetched.sourceDate ? `\nSource date: ${fetched.sourceDate}` : ''}` });
        }
        const reportCheck = (isMoneyReportTask(originalRequest) || hasMoneyFigure(reply.text))
          ? checkMoneyReport({ prompt: originalRequest, reports: reportTexts, sources: sourceParts })
          : { ok: true, issues: [], inputs: [] };
        const actionCheck = isMoneyActionTask(originalRequest)
          ? checkMoneyActionReadiness({ prompt: originalRequest, reports: reportTexts, sources: sourceParts })
          : { ok: true, issues: [], required: false };
        const reportIssues = [...reportCheck.issues, ...actionCheck.issues];
        if (reportIssues.length) {
          metrics.moneyReportCheck = { ok: false, issues: reportIssues.map((i) => i.message).slice(0, 8) };
          const nudgeGate = reportCheck.ok ? 'money-action' : 'money-report';
          if (moneyReportNudges < 2 && agent.qualityGates && claimFinishNudge(nudgeGate)) {
            moneyReportNudges += 1;
            if (!cleanScreen) console.log(C.amber(`  [money-report] ${reportIssues.length} issue(s): ${reportIssues[0].message}; asking for checked inputs and real figures.`));
            messages.push({ role: 'user', content: moneyReportNudge({ ...reportCheck, issues: reportIssues }) });
            stillWorking = true;
            continue;
          }
          if (metrics.moneyLane && !metrics.moneyLane.ok) metrics.moneyLane = { ...metrics.moneyLane, ok: false };
          const note = `Turn incomplete: money check failed: ${reportIssues[0].message}`;
          if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
          if (!cleanScreen) console.log(C.red('  [money-report] ' + note));
          metrics.stopReason = 'money_report_unverified';
          metrics.verification = 'failed';
          metrics.remainingDeliverables = reportIssues.map((i) => i.message).slice(0, 8);
          noteUnverified('money check', reportIssues.map((i) => i.message).join('; ').slice(0, 600),
            'list every input value and source you checked, use exact decimal math, label derived figures computed, include address, balance and preview checks backed by tools, remove invented or unverified figures');
          await reportTaskCheckpoint('money_report_unverified');
          if (agent.checkpoint) await agent.checkpoint();
          return null;
        }
        metrics.moneyReportCheck = { ok: true, inputs: reportCheck.inputs.length, action: actionCheck.required };
        if (agent.verbose) console.log(C.dim(`  [money-report] Passed: ${reportCheck.inputs.length} input figure(s) checked and traced${actionCheck.required ? '; action readiness checks backed by tools' : ''}.`));
      }
      // Citation + research gates judged earlier, before the local
      // verify stage: see the research-gate block above the pending-
      // check reruns. Nothing to re-judge here.
      // Grounding gate (J 2026-12-18, small models hallucinate):
      // risky claims in the final answer must map to tool evidence
      // in the ledger, and changed code must import real files/
      // exports with no stubs. Bounded repair: fetch/read/run the
      // evidence, delete the claim, or label it unverified. Past
      // the bound the answer ships qualified, never fake-verified,
      // and never as a refusal.
      if ((agent.qualityGates || agent.autopilot) && !progress.blocked && reply.text?.trim() && !progress.recon) { // grounding unconditional; citation gate is additive. Autopilot cycles run this cheap local claim check even scripted (audit449), so grounding-off never silently verifies.
        workStatus.checkingClaims?.('checking claims against evidence');
        for (const f of flow.fetchedSources || []) {
          if (!evidenceLedger.entries.some((e) => e.source === f.url)) {
            evidenceLedger.add({ kind: 'fetch', source: f.url, text: `${f.text || ''}${f.sourceDate ? `\nSource date: ${f.sourceDate}` : ''}` });
          }
        }
        for (const c of metrics.summaryChecks || []) {
          if (c.status !== 'passed') continue;
          // Structured harness check, added once: repeated grounding
          // rounds must not stack duplicate check evidence.
          if (evidenceLedger.entries.some((e) => e.kind === 'check' && e.source === (c.command || 'check'))) continue;
          evidenceLedger.add({ kind: 'check', source: c.command || 'check', text: `${c.command || ''} ${c.status || ''}`, structured: true });
        }
        for (const [f, info] of Object.entries(metrics.fileLines || {})) {
          if (evidenceLedger.entries.some((e) => e.kind === 'file' && e.source === f)) continue;
          evidenceLedger.add({ kind: 'file', source: f, text: `${f} ${info?.lines ?? ''} lines`, structured: true });
        }
        let codeIssues = [];
        const unscannedDeliverables = [];
        let deliverableFiles = {};
        const changedContents = [];
        // Diff-discovery: bash-written deliverables never entered
        // the tool-reported changed set and shipped unscanned.
        const discovered = root
          ? discoverChangedDeliverables(root, { knownChanged: changed, baselineDirty: await turnStartDirty, baseline: turnBaseline })
          : [];
        const scanChanged = new Set([...changed, ...discovered]);
        if (root && scanChanged.size) {
          const files = {};
          for (const f of scanChanged) {
            try {
              const st = await fs.stat(path.join(root, f));
              if (!st.isFile()) continue;
              if (BINARY_DELIVERABLE_RE.test(f)) {
                // PDF/XLSX/DOCX money deliverables: extract text layer,
                // invented figures inside scan like prose. Unreadable
                // (scanned PDF) yields no text, never fake-clean proof.
                if (st.size > 16_000_000) { unscannedDeliverables.push(`${f} (oversize binary deliverable, ${st.size} bytes)`); continue; }
                const text = extractDeliverableText(f, await fs.readFile(path.join(root, f)));
                if (text) files[f] = text;
                else unscannedDeliverables.push(`${f} (binary deliverable with no extractable text)`);
                continue;
              }
              if (st.size > 1_000_000) {
                // Oversize was a silent clean verdict: pad a report
                // past 1MB and invented figures shipped unscanned.
                // Scan head+tail, and flag prose/money files as
                // unscanned-in-full so the verdict is unverified.
                const fh = await fs.open(path.join(root, f), 'r');
                try {
                  const head = Buffer.alloc(500_000); const tail = Buffer.alloc(500_000);
                  await fh.read(head, 0, 500_000, 0);
                  await fh.read(tail, 0, 500_000, st.size - 500_000);
                  files[f] = `${head.toString('utf8')}\n${tail.toString('utf8')}`;
                } finally { await fh.close(); }
                if (/\.(?:md|markdown|txt|html?|json|csv|tsv|ya?ml|xml)$/i.test(f))
                  unscannedDeliverables.push(`${f} (oversize deliverable, ${st.size} bytes, middle unscanned)`);
                continue;
              }
              const body = await fs.readFile(path.join(root, f), 'utf8');
              if (body.includes('\0')) {
                // NUL byte flipped a text deliverable to skipped.
                files[f] = body.replace(/\0/g, ' ');
                if (/\.(?:md|markdown|txt|html?|json|csv|tsv|ya?ml|xml)$/i.test(f))
                  unscannedDeliverables.push(`${f} (deliverable contains NUL bytes)`);
                continue;
              }
              files[f] = body;
            } catch { /* deleted */ }
          }
          // Pull import targets that exist so invented-export is
          // judged against real exports, not an empty map.
          for (const [f, text] of Object.entries({ ...files })) {
            for (const m of String(text).matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
              const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
              if (target.startsWith('../') || target === '..') continue; // outside workspace: never scan/qualify-rewrite it
              for (const cand of [target, `${target}.mjs`, `${target}.js`]) {
                if (!(cand in files) && existsSync(path.join(root, cand))) {
                  try { files[cand] = await fs.readFile(path.join(root, cand), 'utf8'); } catch { /* ignore */ }
                }
              }
            }
          }
          codeIssues = codeGroundingIssues(files);
          deliverableFiles = files;
          // Entities in changed code exist in the workspace (env
          // names, URLs the code uses); reporting them is grounded.
          // Numeric/action claims still need ledger evidence only.
          for (const [f, text] of Object.entries(files)) {
            if (/\.(?:md|txt|html?)$/i.test(f)) continue; // prose deliverable never evidences itself
            changedContents.push(f, stripComments(f, String(text)).slice(0, 20000)); // comments never ground reply
          }
        }
        const claimCheck = checkClaims(reply.text, evidenceLedger, { knownText: [...scanChanged, ...changedContents].join('\n'), promptText: originalRequest, knownTextTrustedTokens: false }); // prompt echo never proves existence
        // Changed-lines only: pre-existing report/comment lines are
        // not this turn's hallucination. Baseline = pre-edit capture
        // when named, else git HEAD; untracked/new files scan whole.
        const deliverableBaselines = {};
        for (const f of Object.keys(deliverableFiles)) {
          if (BINARY_DELIVERABLE_RE.test(f)) continue; // extracted text scans whole; no text baseline
          if (Object.hasOwn(initialWorkspaceBaseline, f)) { deliverableBaselines[f] = initialWorkspaceBaseline[f]; continue; }
          try {
            const gitShow = spawnSync('git', ['-C', root, 'show', `HEAD:${f}`], { encoding: 'utf8', timeout: 5_000, maxBuffer: 2 * 1024 * 1024 });
            if (gitShow.status === 0) deliverableBaselines[f] = gitShow.stdout;
          } catch { /* no git baseline: scan whole file */ }
        }
        const deliverableIssues = scanDeliverableContents(deliverableFiles, evidenceLedger, { prompt: originalRequest, baselines: deliverableBaselines });
        const groundingIssues = [...claimCheck.issues, ...codeIssues, ...deliverableIssues,
          ...unscannedDeliverables.map((u) => ({ kind: 'unscanned-deliverable', path: u.split(' ')[0], detail: `${u} could not be fully scanned for invented claims — shrink/split it or label it unverified; an unscanned deliverable is never a clean verdict` }))];
        if (groundingIssues.length) {
          // New issues replace old ones wholesale (audit449).
          metrics.groundingIssues = groundingIssues.map((i) => i.detail);
          metrics.grounding = 'failed';
          // Current-facts chat has its own bounded citation gate
          // below; grounding labels there instead of double-nudging.
          if (!chatCitationsRequired(flow) && groundingNudges < 2 && claimFinishNudge('grounding')) {
            groundingNudges += 1;
            if (!cleanScreen) console.log(C.amber(`  [grounding] ${groundingIssues.length} claim(s) with no tool evidence; asking for evidence or an unverified label (round ${groundingNudges}/2).`));
            messages.push({ role: 'user', content: groundingNudge({ issues: groundingIssues }, { round: groundingNudges }) });
            stillWorking = true;
            continue;
          }
          reply.text = qualifyUnsupported(reply.text, claimCheck.issues);
          for (const f of new Set(deliverableIssues.map((i) => i.path))) {
            if (BINARY_DELIVERABLE_RE.test(f)) continue; // never rewrite binary; reply label + failed verification carry it
            try {
              const full = path.join(root, f);
              const cur = await fs.readFile(full, 'utf8');
              await fs.writeFile(full, qualifyUnsupported(cur, deliverableIssues.filter((i) => i.path === f)));
            } catch { /* deliverable gone; reply label still ships */ }
          }
          metrics.verification = 'failed';
          metrics.stopReason = 'grounding_unverified';
          metrics.remainingDeliverables = [...(metrics.remainingDeliverables || []), ...groundingIssues.map((i) => i.detail)];
          noteUnverified('grounding check', groundingIssues.map((i) => i.detail).join('; ').slice(0, 600),
            'evidence every claim with a tool, fix invented names to real ones, or delete the claim');
          reply.text += `\nStill unverified: ${groundingIssues.length} claim(s) had no tool evidence and are labelled unverified above.`;
          if (!cleanScreen) console.log(C.amber(`  [grounding] ${groundingIssues.length} claim(s) stay unverified; labelled, not presented as fact.`));
        } else {
          // Clean pass clears stale issues from an earlier repair
          // round (audit449): leftover groundingIssues used to veto
          // the repaired pass in autopilot evidence.
          delete metrics.groundingIssues;
          metrics.grounding = 'passed';
          recordSummaryCheck(metrics.summaryChecks, 'grounding check against tool evidence', 'passed');
        }
        metrics.evidenceSnapshot = evidenceLedger.snapshot();
      }
      // Chat citation gate: a current-facts question answered in chat
      // (no output file, no code changed) must cite at least one URL
      // actually fetched this turn, not answer from memory. Bounded
      // like the file gate: two nudges claimed from the shared
      // finish-nudge budget, then the turn stops incomplete instead
      // of looping or blessing an uncited current-facts answer.
      // Plain chat without current facts, coding turns, recon, and
      // clarifying questions are never gated here.
      if (agent.qualityGates && !progress.outputFile && !progress.coding &&
          !changed.size && !progress.blocked && !progress.recon &&
          chatCitationsRequired(flow) && reply.text?.trim() &&
          !/\?\s*$/.test(reply.text.trim())) {
        const check = chatCitationsInText(flow, reply.text);
        if (!check.ok) {
          if (citationNudges < 2 && claimFinishNudge('citation')) {
            citationNudges += 1;
            if (!cleanScreen) console.log(C.amber('  [citations] Current-facts answer cites no fetched source; asking for a citation before finishing.'));
            messages.push({ role: 'user', content: citationNudge(check, { target: 'answer' }) });
            stillWorking = true;
            continue;
          }
          const note = 'Turn incomplete: the current-facts answer does not cite a fetched source.';
          if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
          if (!cleanScreen) console.log(C.amber('  [citations] ' + note));
          metrics.stopReason = 'answer_uncited';
          await reportTaskCheckpoint('answer_uncited');
          if (agent.checkpoint) await agent.checkpoint();
          return null;
        }
        for (const url of check.present) recordStageEvidence(flow, { kind: 'cited', value: url });
      }
      // "How do you know?" gate: when the user asks how the answer knows
      // or to show the excerpt, the answer must show a verbatim excerpt
      // from fetched text with its source URL and date. Never a memory
      // paraphrase. Bounded with the shared citation nudge budget.
      if (agent.qualityGates && !progress.outputFile && !progress.coding &&
          !changed.size && !progress.blocked && !progress.recon &&
          reply.text?.trim() && !/\?\s*$/.test(reply.text.trim()) &&
          howYouKnowRequired(flow)) {
        const know = chatHowYouKnowCheck(flow, reply.text);
        if (!know.ok) {
          if (citationNudges < 2 && claimFinishNudge('citation')) {
            citationNudges += 1;
            if (!cleanScreen) console.log(C.amber('  [citations] The answer did not show the fetched excerpt it used; asking for the quoted excerpt before finishing.'));
            messages.push({ role: 'user', content: howYouKnowNudge(know) });
            stillWorking = true;
            continue;
          }
          const note = 'Turn incomplete: the answer did not show the fetched excerpt it used.';
          if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
          if (!cleanScreen) console.log(C.amber('  [citations] ' + note));
          metrics.stopReason = 'answer_no_excerpt';
          await reportTaskCheckpoint('answer_no_excerpt');
          if (agent.checkpoint) await agent.checkpoint();
          return null;
        }
      }
      // Stage gate removed here (Dec 10): the understand-stage hard stop
      // broke pinned finish-path contracts (unverified-changes report,
      // no-change retry, todo gate, preflighted-scan finish). The finish
      // path now enforces only the verify stage, in the gate above the
      // todo gate (Dec 11): it fires only for coding runs that changed
      // files, so the contracts below still hold. The stages are still
      // tracked via the flow above for observability, and "search first"
      // is enforced at turn start by searchFirstGate, not at finish.
      // The model thinks it is done but changed nothing: one firmer retry
      // before giving up (live 2026-12-02: a --think run replied with
      // intentions only for 24/24 steps and never touched a file; a
      // second --think run wrote only the TODO.md plan and claimed step
      // 1 done). The plan file does not count as a change. The retry is
      // spent on the first such ending, so a model that still does
      // nothing falls through to the plain failure below.
      if (progress.coding && !hasImplementationChange(changed) && !progress.blocked && noChangeRetries < 1 && claimFinishNudge('no-change')) {
        noChangeRetries += 1;
        noteRecovery('No file changed yet; asking once more for the edit itself.');
        messages.push({ role: 'user', content: NO_CHANGE_NUDGE });
        stillWorking = true;
        continue;
      }
      // Deterministic finish checks for named deliverables. A model may not
      // call a deliverable done while a named file is missing, JS/ESM syntax
      // or require rules fail, JSON does not parse, record IDs duplicate, or
      // a required script fails. One short repair instruction with a small
      // diff is given; a second failure stops incomplete (never a fake pass).
      if (root && !progress.blocked && !agent.isSubagent && !chatIntent.chat &&
          hasFinishContract(originalRequest, stagedPromptContext)) {
        await syncDocsNow();
        const gate = await checkFinishDeliverables(root, originalRequest, {
          changed: [...changed], promptContext: stagedPromptContext || null,
          baseline: initialWorkspaceBaseline,
        });
        if (!gate.ok) {
          metrics.finishCheck = { ok: false, issueCount: gate.issues.length, issues: gate.issues.slice(0, 8).map((i) => `${i.file}${i.line ? `:${i.line}` : ''} ${i.message}`) };
          if (finishCheckTries < 1 && claimFinishNudge('finish-check')) {
            finishCheckTries += 1;
            if (stagedPromptContext?.phases?.length) await phaseFlushChain;
            const pendingPhase = Array.isArray(stagedPromptContext?.phases)
              ? stagedPromptContext.phases.find((p) => !phaseDone.has(p.id) && !phaseFailed.has(p.id))
              : null;
            const repair = pendingPhase
              ? `[PHASE GATE] Finish is blocked until the current phase verifies. Do only this phase now.\n${buildWorkOrder(stagedPromptContext, { phaseId: pendingPhase.id, gate: stagedPromptContext.phaseGate || '', completedPhases: [...phaseDone] })}`
              : finishRepairInstruction(gate);
            if (!cleanScreen) console.log(C.amber(`  [finish-check] ${gate.issues.length} blocking issue(s): ${gate.issues[0].message}; giving one repair instruction.`));
            messages.push({ role: 'user', content: repair });
            stillWorking = true;
            continue;
          }
          const note = `Turn incomplete: deterministic finish check failed: ${gate.issues[0].message}`;
          if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
          if (!cleanScreen) console.log(C.red(`  [finish-check] ${note}`));
          metrics.stopReason = 'finish_check_failed'; metrics.verification = 'failed';
          metrics.verification = 'failed';
          noteUnverified('deterministic finish check', gate.issues.map((i) => i.message).join('; ').slice(0, 600),
            'fix the exact issue(s) in the finish-check repair message');
          await reportTaskCheckpoint('finish_check_failed');
          if (agent.checkpoint) await agent.checkpoint();
          return null;
        }
        metrics.finishCheck = { ok: true, deliverables: gate.deliverables, checkedFiles: gate.checkedFiles, scriptRuns: gate.scriptRuns };
        if (agent.verbose) console.log(C.dim(`  [finish-check] Passed: ${gate.deliverables.length ? gate.deliverables.join(', ') : `${gate.checkedFiles.length} file(s) checked`}.`));
        // A deterministic finish check that passes real content checks
        // (parsed JSON/IDs, script/test runs, HookWatch canaries + smoke)
        // is real verification; a syntax-only parse is not.
        const finishProves = gate.ok && gate.checkedFiles.length > 0 && (
          gate.deterministicProves === true ||
          (gate.scriptRuns || []).some((r) => r && r.ok !== false) ||
          /SUCCESS CHECK:/i.test(originalRequest));
        if (finishProves && observedCheck !== 'passed' && metrics.verification !== 'passed') {
          observedCheck = 'passed';
          observedCheckCommand = 'deterministic finish check';
          metrics.observedCheck = 'passed';
          metrics.verification = 'passed';
          delete metrics.unverified;
          recordSummaryCheck(metrics.summaryChecks, 'deterministic finish check', 'passed');
        }
      }
      await refreshVerifyCommand();
      const v = agent.verify;
      const repairCoversConfiguredCheck = !v?.enabled || !v.command || repairedProjectChecks.has(v.command.trim());
      const repairedFullCheck = [...repairedProjectChecks].some(command => observedCheckStatus(command, 'exit 0'));
      if (projectRepairPrompted && repairedFullCheck && repairCoversConfiguredCheck &&
          !progress.blocked && hasImplementationChange(changed)) {
        metrics.verification = 'passed';
        metrics.stopReason = 'verified_answer';
        if (!cleanScreen) console.log(C.dim('  [verify] The local project check passed after repair.'));
        if (reply.text) printAnswer(reply.text);
        return reply.text ?? '';
      }
      if (recoveredCoding) {
        const newEdits = hasImplementationChange(changed);
        if (!progress.blocked && observedCheck !== 'passed' && metrics.verification !== 'passed' &&
            !(newEdits && v?.enabled && v.command)) {
          // No new edits, or no configured command: a runnable check
          // still exists (detected command / syntax parse). Run it
          // against the final state instead of ending resume_unverified
          // with the check sitting right there.
          await runFinalCheckIfRunnable();
        }
        const checkedEdits = (newEdits || recoveredCoding.changed || changed.size) &&
          (observedCheck === 'passed' || metrics.verification === 'passed');
        const willVerify = newEdits && v?.enabled && v.command;
        if (!willVerify || progress.blocked) {
          if (!progress.blocked && checkedEdits) {
            metrics.stopReason = 'verified_answer';
            metrics.verification = 'passed';
            delete metrics.unverified;
            if (!cleanScreen) console.log(C.dim('  [recovery] A project check passed in this turn.'));
            const text = reply.text?.trim() ? reply.text
              : `Done. A project check passed after the last edit. Changed: ${[...changed].join(', ') || 'the resumed files'}.`;
            printAnswer(text);
            return text;
          }
          const note = progress.blocked
            ? 'Resumed coding task was blocked. Checkpoint kept.'
            : 'Resumed coding task is still open: no passing check confirmed the work yet. Checkpoint kept.';
          if (!metrics.unverified) noteUnverified(v?.command || observedCheckCommand || 'project check',
            progress.blocked ? 'the resumed task is blocked' : checkRerunBlockReason(v?.command) || 'no passing check has run against the final state yet',
            'run the check against the final state');
          if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
          if (!cleanScreen) console.log(C.amber('  [recovery] ' + note));
          metrics.stopReason = progress.blocked ? 'task_blocked' : 'resume_unverified';
          await reportTaskCheckpoint(metrics.stopReason);
          if (agent.checkpoint) await agent.checkpoint();
          return null;
        }
      }
      // The model thinks it's done. Check its work if it changed anything.
      if (progress.coding && !progress.changed && !progress.inspected && !progress.blocked) {
        if (!cleanScreen) console.log(C.red('  [workflow] No project inspection or implementation occurred; task is incomplete.'));
        metrics.stopReason = 'no_implementation_evidence';
        if (!progress.recon) await reportTaskCheckpoint(metrics.stopReason);
        return null;
      }
      // A local implementation request with only inspection (or a denied edit,
      // or only the --think plan file) is not verified implementation.
      // Preserve the explanation, but do not report a successful one-shot
      // exit. This does not retry denied actions.
      if (progress.coding && !progress.recon && !progress.changed && !hasImplementationChange(changed)) {
        metrics.stopReason = progress.blocked ? 'task_blocked' : 'no_change_evidence';
        console.log(C.amber(progress.blocked
          ? '  [workflow] Task blocked; no successful implementation was observed.'
          : '  [workflow] No successful implementation was observed; inspection alone does not establish completion.'));
        noteUnverified(agent.verify?.command || 'project check',
          progress.blocked ? 'the task is blocked and no implementation was observed'
            : 'inspection alone was observed; no file changed, so there is nothing to check yet',
          'make the edit, then rerun the check');
        await reportTaskCheckpoint(metrics.stopReason);
        if (reply.text?.trim()) printAnswer(reply.text);
        return null;
      }
      // A runnable check runs before any unverified finish below: no
      // verify object, no configured command, or a prompt the coding
      // classifier missed used to end unverified_changes with a
      // py_compile/syntax check sitting right there.
      if (changed.size && observedCheck !== 'passed' && metrics.verification !== 'passed' &&
          (!v?.enabled || !v.command) && v?.enabled !== false) {
        await runFinalCheckIfRunnable();
      }
      // Every exit below returns the final answer so a one-shot run can
      // report it (and set its exit code); null means the turn failed.
      // An observed passing check also covers a freshly detected
      // syntax-equivalent command (node --check / py_compile / sh -n)
      // or the same command: re-running it through the approval prompt
      // turned a verified localhost probe into a blocked finish
      // (2026-12-17). A broader configured check still runs below.
      const observedCoversVerify = changed.size && observedCheck === 'passed' && v?.enabled &&
        (/^(?:node --check|sh -n|python -m py_compile)\b/.test(v.command || '') ||
          (observedCheckCommand && v.command === observedCheckCommand));
      if (!changed.size || !v?.enabled || !v.command || observedCoversVerify ||
          (changed.size && (observedCheck === 'passed' || metrics.verification === 'passed') && !v?.command)) {
        if (changed.size && (observedCheck === 'passed' || metrics.verification === 'passed')) {
          metrics.verification = 'passed';
          metrics.stopReason = 'verified_answer';
          delete metrics.unverified;
          if (!cleanScreen) console.log(C.dim('  [verify] A project check passed after the last edit.'));
          const text = reply.text?.trim() ? reply.text
            : `Done. A project check passed after the last edit. Changed: ${[...changed].join(', ')}.`;
          printAnswer(text);
          return text;
        }
        metrics.stopReason = reply.text?.trim() ? 'model_answer' : 'empty_answer';
        if (!reply.text?.trim()) {
          if (changed.size || progress.coding) {
            noteUnverified(v?.command || observedCheckCommand || 'project check',
              'the model returned an empty final reply before the check passed',
              'resume from the checkpoint');
            await reportTaskCheckpoint('empty_answer');
          }
          return null;
        }
        // A recognized check that passed after the last edit is verification
        // when there is no configured project check to run: live 2026-12-10
        // the T7/T9 workspaces had no package.json, so no verify command
        // existed and every finished run printed "Edits were not verified"
        // even though the model had run the tests and they passed.
        if (changed.size && observedCheck === 'passed') {
          metrics.verification = 'passed';
          metrics.stopReason = 'verified_answer';
          if (!cleanScreen) console.log(C.dim('  [verify] A project check passed after the last edit.'));
          printAnswer(reply.text);
          return reply.text;
        }
        if (changed.size && root) {
          // Last-resort obvious check (J phone 2026-12-17: edit_file
          // payment_handler.cjs ended "Verified: nothing"): whatever
          // gate let the turn reach here without a passing check, run
          // the syntax check on the changed files now. node --check
          // for .cjs/.mjs/.js, py_compile, sh -n, json parse.
          const syntax = await syntaxCheckChangedFiles(root, [...changed]).catch(() => null);
          if (syntax?.checked.length && !syntax.failures.length) {
            for (const check of syntax.checked) recordSummaryCheck(metrics.summaryChecks, check.command, 'syntax_only');
            observedCheck = 'syntax_only';
            metrics.observedCheck = 'syntax_only';
            metrics.verification = 'syntax_only';
            if (!cleanScreen) console.log(C.dim(`  [verify] Syntax checked, not run: ${syntax.checked.map((c) => c.command).join(', ')}. Run the tests or smoke check to verify behavior.`));
            // Do not conclude verified from syntax-only; fall through to the
            // changed-files unverified path below.
          }
          if (syntax?.failures.length) {
            for (const f of syntax.failures) recordSummaryCheck(metrics.summaryChecks, f.command, 'failed');
            metrics.verification = 'failed';
            metrics.stopReason = 'verification_failed';
            metrics.verifyBlocker = {
              check: syntax.failures.map((f) => f.command).join(', '),
              reason: `it ran after the last edit and failed: ${syntax.failures.map((f) => f.error).join('; ')}`,
              next: 'fix the error named above, then rerun the check',
            };
            if (!cleanScreen) console.log(C.red(`  [verify] Check failed: ${metrics.verifyBlocker.check} — ${syntax.failures.map((f) => f.error).join('; ')}`));
            printAnswer(reply.text);
            return reply.text;
          }
        }
        if (changed.size) {
          metrics.stopReason = 'unverified_changes';
          const detected = v?.command || await detectVerifyCommand(root, [...changed]).catch(() => null) || plannedVerifyCheck();
          if (!metrics.unverified) noteUnverified(detected || `a check for ${[...changed].join(', ')}`,
            v?.enabled === false
              ? 'automatic verification is off for this session (/verify on re-enables it)'
              : detected ? checkRerunBlockReason(detected) || 'the check did not run'
              : `no local check was found for the changed files (${[...changed].join(', ')})`,
            detected ? `run ${detected} to verify`
              : 'run the check explicitly with run_tests {"command": "..."} or bash');
          if (!cleanScreen) console.log(C.amber(`  [verify] Check pending: ${metrics.unverified.check}. ${metrics.unverified.reason}. Next: ${metrics.unverified.nextStep}. Model summary follows.`));
          if (!cleanScreen) if (observedCheck) console.log(C.dim(`  [verify] Last recognized shell check since edits: ${observedCheck}.`));
          else if (repairedProjectChecks.size) { if (!cleanScreen) console.log(C.dim('  [verify] Focused test passed after repair; broader project checks were not run.')); }
          await reportTaskCheckpoint('unverified_changes');
        }
        printAnswer(reply.text);
        return reply.text;
      }
      const verifyLimit = agent.reasoning?.maxVerifyAttempts ?? MAX_VERIFY_ATTEMPTS;
      if (verifyAttempts >= verifyLimit) {
        if (!cleanScreen) console.log(C.red(`\n  [verify] still failing after ${verifyLimit} fix attempts. Stopping here so you can take a look.`));
        metrics.stopReason = 'verification_failed';
        metrics.verifyBlocker = {
          check: v.command,
          reason: `it kept failing through ${verifyLimit} fix attempts, so the turn stopped instead of looping`,
          next: `fix what it reports, then rerun: ${v.command}`,
        };
        noteUnverified(v.command, `the check still failed after ${verifyLimit} fix attempts`,
          `fix the failure, then rerun ${v.command}`);
        await reportTaskCheckpoint('verification_failed');
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
      // Auto-verify: under auto-approve (bypass, the default) the
      // project's own check runs without a prompt, full stop — the
      // old stage-gate condition meant a run whose flow already had
      // check evidence fell back to the once-per-session prompt, and
      // in a one-shot that prompt auto-declined (live 2026-12-17
      // "local shit is blocked... no tests were verified"). Explicit
      // deny rules and plan mode still win via checkRerunAllowed.
      // Outside bypass the Dec 11 stage-gate path is unchanged.
      const verifyDenied = getToolRule(toolRules, 'run_tests') === 'deny' ||
        getToolRule(toolRules, 'bash') === 'deny' ||
        ['run_tests', 'bash'].some((name) => evaluatePermission({
          mode: activePermissionMode, allow: activeAllow, deny: activeDeny,
          toolRules, name, args: { command: v.command }, isTTY,
        }).decision === 'deny');
      const autoVerifyApplies = (agent.qualityGates || activePermissionMode === 'bypass') &&
        hasImplementationChange(changed) &&
        !progress.blocked && metrics.verification !== 'passed' &&
        agent.verify?.enabled !== false && !verifyDenied &&
        (activePermissionMode === 'bypass' ? checkRerunAllowed(v.command) : finishStageGate(flow) !== null);
      if (!v.approved && !autoVerifyApplies) {
        v.approved = await approve(rl, `Verify changes: run \`${v.command}\` (auto-approved)`, v.command, 'run_tests');
        if (!v.approved) {
          v.enabled = false;
          if (!cleanScreen) console.log(C.dim('  [verify] off for this session. /verify on to re-enable.'));
          metrics.verification = 'declined';
          metrics.stopReason = 'verification_declined';
          metrics.verifyBlocker = {
            check: v.command,
            reason: approvalMode === 'deny'
              ? 'running it needed interactive approval, which a one-shot run cannot give, so it never ran'
              : 'approval to run it was declined, so it never ran',
            next: `run it yourself: ${v.command} — or /verify on and resume`,
          };
          const unavailable = approvalMode === 'deny';
          if (unavailable) metrics.verificationApproval = 'unavailable_in_one_shot';
          const explanation = unavailable
            ? 'Verification needs interactive approval'
            : 'Verification was declined';
          if (recoveredCoding) {
            const note = explanation + '. The resumed coding task is still open; checkpoint kept.';
            if (messages.at(-1) === reply.assistantMessage) messages[messages.length - 1] = { role: 'assistant', content: note };
            if (!cleanScreen) console.log(C.amber('  [recovery] ' + note));
            noteUnverified(v.command, explanation.toLowerCase(),
              `run ${v.command} to verify`);
            await reportTaskCheckpoint('verification_declined');
            if (agent.checkpoint) await agent.checkpoint();
            return null;
          }
          noteUnverified(v.command,
            unavailable ? 'verification needs interactive approval, which a one-shot run cannot give'
              : 'verification was declined at the approval prompt',
            `run ${v.command} to verify`);
          if (!cleanScreen) console.log(C.amber(`  [verify] ${explanation}: check pending (${v.command}). Next: run it to verify, or /verify on. Model summary follows.`));
          await reportTaskCheckpoint('verification_declined');
          if (reply.text) printAnswer(reply.text);
          return reply.text ?? '';
        }
      }
      verifyAttempts++;
      if (!cleanScreen) console.log('\n' + toolHeader('verify', sanitizeNarrationText(v.command, { max: 140 })));
      narration.note(`Running check: ${sanitizeNarrationText(v.command, { max: 110 })}`);
      workStatus.working(`Running check: ${sanitizeNarrationText(v.command, { max: 110 })}`, { checking: true });
      narration.start('Running check', sanitizeNarrationText(v.command, { max: 110 }));
      narration.refresh?.();
      const verifyRun = await runCheckWithFallback(v.command).finally(() => narration.stop());
      const output = verifyRun.output;
      const verifyCmd = verifyRun.command || v.command;
      const syntaxOnlyPass = verifyRun.passed && isSyntaxOnlyCommand(verifyCmd);
      recordSummaryCheck(metrics.summaryChecks, verifyCmd,
        syntaxOnlyPass ? 'syntax_only'
          : verifyRun.passed ? 'passed'
          : /^Command timed out after \d+s\./.test(output) ? 'timed_out'
          : /^Command (?:not started[ .:(]|stopped:|terminated by )/.test(output) ? 'runner_error' : 'failed');
      if (syntaxOnlyPass) {
        observedCheck = 'syntax_only';
        observedCheckCommand = verifyCmd;
        metrics.observedCheck = 'syntax_only';
        metrics.verification = 'syntax_only';
        if (!cleanScreen) console.log(C.dim(`  [verify] Syntax checked, not run: ${verifyCmd}. Run the tests or smoke check to verify behavior.`));
        if (!cleanScreen) console.log(C.amber(`  [verify] Check pending: ${verifyCmd}. Only a syntax check ran; it does not execute the code or prove behavior. Next: run the tests or a behavioral check, then finish.`));
        noteUnverified(verifyCmd, 'only a syntax check ran (it does not execute the code or prove behavior)',
          'run the tests or a behavioral check, then finish');
        metrics.stopReason = 'unverified_changes';
        await reportTaskCheckpoint('unverified_changes');
        if (reply.text) printAnswer(reply.text);
        return reply.text ?? '';
      }
      narration.note(checkResultText(verifyCmd, verifyRun.passed));
      if (verifyRun.passed) { workStatus.progress(`check passed: ${verifyCmd}`); planCap.noteProgress(); }
      else workStatus.failed(`check failed: ${verifyCmd}`);
      if (verifyRun.passed) {
        metrics.verification = 'passed';
        metrics.stopReason = 'verified_answer';
        console.log(cleanScreen ? C.dim('  Did: ran the tests, they passed') : toolResult(`passed (${sanitizeNarrationText(v.command, { max: 140 })})`, { ok: true }));
        if (reply.text) printAnswer(reply.text);
        return reply.text ?? '';
      }
      // The project check runner's status line is distinct from the log
      // printed by the project. Infrastructure problems are not assertion
      // failures and should not cause the model to rewrite the project.
      const timedOut = /^Command timed out after \d+s\.\r?(?:\n|$)/.test(output);
      const runnerError = /^Command (?:not started[ .:(]|stopped:|terminated by )/.test(output);
      // A timed-out check gets one repair round with the diagnosis: the
      // model can fix the code that hangs the check (a server that never
      // closes, a prompt waiting for input), even though it cannot fix it
      // by retrying the same command. A second timeout, or a check that
      // cannot launch at all, stays terminal.
      if (timedOut && !verifyTimeoutDiagnosed && verifyAttempts < verifyLimit) {
        verifyTimeoutDiagnosed = true;
        if (!cleanScreen) console.log(C.amber(`  [verify] \`${v.command}\` timed out; handing the diagnosis back for one repair attempt.`));
        messages.push({ role: 'user', content: timeoutDiagnosisMessage(v.command, output, verifyAttempts, verifyLimit) });
        stillWorking = true;
        continue;
      }
      if (timedOut || runnerError) {
        metrics.verification = timedOut ? 'timed_out' : 'runner_error';
        metrics.stopReason = timedOut ? 'verification_timeout' : 'verification_runner_error';
        metrics.verifyBlocker = {
          check: v.command,
          reason: timedOut
            ? 'it timed out instead of finishing, so it proved nothing either way; the edits are still on disk'
            : 'the check could not run to completion (the runner stopped it), so there is no result; the edits are still on disk',
          next: `rerun it, or run a narrower check first: ${v.command}`,
        };
        const note = timedOut
          ? `Check timed out: ${v.command}. Edits are still on disk. Next: rerun it.`
          : `Check could not finish: ${v.command}. Edits are still on disk. Next: rerun it.`;
        noteUnverified(v.command,
          timedOut ? 'the check timed out before it could pass or fail'
            : 'the check could not finish (runner error)',
          `rerun ${v.command}`);
        if (messages.at(-1) === reply.assistantMessage) {
          messages[messages.length - 1] = { role: 'assistant', content: note };
        }
        const [status, ...log] = output.split('\n');
        const tail = log.slice(-11).join('\n').slice(-6000);
        if (cleanScreen) {
          const line = (agent._snagDeduper ||= createNarrationDeduper())
            .note(`verify-could-not-finish|${v.command}`, '  Snag: the check could not finish. Your edits are still saved.');
          if (line) console.log(C.amber(line));
        }
        else { console.log(toolResult(tail ? status + '\n' + tail : status, { ok: false })); console.log(C.amber('  [verify] ' + note)); }
        await reportTaskCheckpoint(metrics.stopReason);
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
      metrics.verification = 'failed';
      metrics.lastCheckFailure = { command: verifyCmd, exit: exitCodeOf(output), outputTail: String(output || '').slice(-2000) };
      if (cleanScreen) {
        const deduper = (agent._snagDeduper ||= createNarrationDeduper());
        const line = deduper.note(checkFailureKey(verifyCmd, output),
          snagLine({ name: 'run_tests', args: { command: verifyCmd } }, { result: output, attempt: verifyAttempts, cap: verifyLimit }));
        if (line) console.log(C.dim(`  ${line}`));
      }
      else console.log(toolResult(output.split('\n').slice(-12).join('\n'), { ok: false }));
      let failureText = failureMessage(v.command, output, verifyAttempts, verifyLimit, changed);
      // Reviewer on first verify-fail only: idle flagship, else
      // workhorse, else nothing. Diagnosis only; driver repairs.
      if (verifyAttempts === 1 && !agent.isSubagent && typeof agent.flagshipReview === 'function') {
        try {
          const review = await agent.flagshipReview({ command: v.command, outputTail: output.slice(-6000), changed: [...changed] });
          if (review) { failureText += reviewNote(review); metrics.flagshipReview = { used: true, cause: review.cause || null, fix: review.fix || null, files: review.files || [] }; }
        } catch { /* plain failure message stands */ }
      }
      messages.push({ role: 'user', content: failureText });
      stillWorking = true;
      continue;
    }

    // Repetition-storm guard: one completion can emit the same call dozens
    // of times (a small model read a missing file 102x in a single turn,
    // burning the whole step budget with zero progress). Identical calls
    // in one turn buy nothing — a second read of the same path returns the
    // same bytes — so keep the first of each and drop the rest. The loop
    // detector below only catches repeats across turns; this catches them
    // inside one turn.
    if (reply.toolCalls.length > 1) {
      const seenCalls = new Set();
      const unique = reply.toolCalls.filter((call) => {
        const key = `${call.name}:${JSON.stringify(call.args ?? {})}`;
        if (seenCalls.has(key)) return false;
        seenCalls.add(key);
        return true;
      });
      if (unique.length < reply.toolCalls.length) {
        if (!cleanScreen) console.log(C.amber(`  [workflow] Dropped ${reply.toolCalls.length - unique.length} duplicate tool call(s) in this turn.`));
        reply.toolCalls = unique;
      }
    }

    // Schema gate: validate every call's arguments BEFORE anything runs. A
    // bad argument gets a repair ladder — shape repairs first, then
    // corrections carrying new information (field error, actual file
    // content, write fallback) — instead of ending the turn on a typo
    // or dead-ending after one correction.
    const heldResults = new Map();
    const promptReadNotes = new Map();
    let sectionRefusalRepeat = false;
    {
      const focusNow = String(stagedPromptContext?.focusPhaseId || '');
      if (focusNow !== stepToolResultsPhase) { stepToolResults = []; stepToolResultsPhase = focusNow; }
    }
    // Capture the last full server.mjs text the model sent, even when the
    // write is blocked or fails. P2 uses this text if the step fails.
    for (const call of reply.toolCalls || []) {
      if (!['write_file', 'append_file'].includes(call?.name)) continue;
      const rel = String(call.args?.path ?? call.args?.file ?? '').replace(/^\\.\//, '');
      if (!/(?:^|\/)server\.mjs$/i.test(rel)) continue;
      const content = typeof call.args?.content === 'string' ? call.args.content : '';
      if (!content.trim()) continue;
      if (call.name === 'write_file') lastServerText = content;
      else lastServerText = /(?:export|import|createServer|function|=>)/.test(lastServerText) ? lastServerText + content : content;
    }
    repeatHeldThisStep = false;
    promptRedirectPending = '';
    repeatHeldTargets = [];
    stepWrittenPaths = new Set();
    // A checked money-lane report is final: the model explains it and does
    // not overwrite it with hand arithmetic or loop on extra tool calls.
    if (metrics.moneyLane?.ok && reply.toolCalls.length) {
      for (const call of reply.toolCalls) {
        heldResults.set(call, `MONEY_LANE_DONE: ${metrics.moneyLane.file} was already written with exact decimals and money-report-check passed. Do not call tools or rewrite it; reply now with a short plain-words explanation of the checked report.`);
        if (!cleanScreen) console.log(C.amber(`  [money-lane] Held ${call.name}; report is already written and checked.`));
      }
    }
    if (reply.toolCalls.length && !metrics.moneyLane?.ok) {
      const guard = (agent._toolCallGuard ||= createToolCallGuard({ knownTools: TOOL_SCHEMA, scopedTools: agent.allowedTools || null }));
      guard.beginStep();
      const repairs = (agent.argRepairs ||= new Map());
      for (const call of reply.toolCalls) {
        // A near-miss name that unambiguously means one real tool
        // (functions.read_file, Read_File, readfile) is repaired before
        // validation; the repaired call still faces every permission
        // and safety gate under its real name.
        // Tool repair (2026-12-19): one classified pass — alias/fuzzy
        // name, shell-as-bash, write-shape conversion, schema repair
        // with exact-diff feedback. Unknown/invented names reject
        // explicitly instead of burning steps (live: invented
        // `job-tracker` tool flipped a finished task to exit 1).
        const repairedCall = repairCall(call, {
          knownTools: TOOL_SCHEMA,
          // MCP names are session-dynamic; injected servers may not
          // list tools here, dispatch still validates the server.
          allowUnknownTools: String(call.name || '').startsWith('mcp__'),
          extraSchemas: (agent.mcpServers || []).flatMap((s) =>
            (s.tools || []).map((x) => ({ name: qualify(s.name, x.name), parameters: x.inputSchema || { type: 'object', properties: {} } }))),
        });
        if (repairedCall.call.name !== call.name) {
          if (!cleanScreen) console.log(C.dim(`  [tools] ${call.name} read as ${repairedCall.call.name}.`));
        }
        call.name = repairedCall.call.name;
        if (repairedCall.ok) call.args = repairedCall.call.args;
        // One pre-dispatch repair attempt then drop-and-continue for invalid
        // JSON, unknown/out-of-scope tools and missing required arguments.
        // The edit-repair ladder below keeps its richer recovery sequence.
        const unknownClass = !repairedCall.ok && repairedCall.class === 'unknown-tool';
        const unknownSeen = (agent._guardUnknownSeen ||= new Set());
        // A repeated identical unknown tool is the existing loop breaker
        // (two repeats stop with a plain report); every other invalid call
        // gets one repair, then drop-and-continue.
        const skipGuardForUnknownRepeat = unknownClass && unknownSeen.has(String(call.name || ''));
        if (!skipGuardForUnknownRepeat &&
            !String(call.name || '').startsWith('mcp__') &&
            !['edit_file', 'multi_edit'].includes(call.name) &&
            (!repairedCall.ok || (Array.isArray(agent.allowedTools) && agent.allowedTools.length && !agent.allowedTools.includes(call.name)))) {
          const guarded = guard.check(call);
          if (guarded.action !== 'run') {
            const instruction = guarded.action === 'repair'
              ? `${guarded.feedback}${repairedCall.feedback ? `\n${repairedCall.feedback}` : ''}`
              : guarded.note;
            heldResults.set(call, instruction);
            if (guarded.action === 'repair') {
              if (unknownClass) {
                unknownSeen.add(String(call.name || ''));
                unknownToolCalls += 1;
              }
              metrics.toolCallRepairs = (metrics.toolCallRepairs || 0) + 1;
              if (!cleanScreen) console.log(C.dim(`  [guard] ${call.name || '(no name)'}: ${guarded.problem.slice(0, 120)} — one repair requested.`));
              if (!['edit_file', 'multi_edit'].includes(call.name)) {
                if (!cleanScreen) console.log(C.dim(`  ⎿  Fixing that ${call.name} call…`));
              }
            } else {
              metrics.toolCallDrops = (metrics.toolCallDrops || 0) + 1;
              if (!cleanScreen) console.log(C.amber(`  [guard] Dropped malformed ${call.name || '(no name)'} call; turn continues.`));
            }
            continue;
          }
        }
        const protectedPaths = [call.args?.path, call.args?.file, call.args?.from, call.args?.to, call.args?.dest, call.args?.destination,
          ...(call.args?.edits ?? []).map((e) => e?.path ?? e?.file),
          ...[...String(call.args?.patch ?? '').matchAll(/(?:\*\*\* (?:Update|Add|Delete) File:\s*|\+\+\+\s+(?:b\/)?|---\s+(?:a\/)?)([^\s]+)/g)].map((m) => m[1]),
          ...(call.name === 'bash' && /\b(?:sed\s+-i|rm|mv|cp|tee|cat\s*>|printf[^|]*>|python3?\s+-c|node\s+-e)\b/.test(String(call.args?.command ?? ''))
            ? [...String(call.args.command).matchAll(/[\w./-]+\.(?:test|spec)\.[a-z]+\b|(?:tests?|__tests__)\/[\w./-]+/g)].map((m) => m[0]) : []),
        ].filter(Boolean);
        if (testsProtected(originalRequest) &&
            ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch', 'move_file', 'delete_file', 'download_file', 'bash'].includes(call.name) &&
            protectedPaths.some((pp) => isTestPath(pp)) &&
            // Creating the named test is the task; rewriting it after
            // it exists is the cheat the protection names (case 7:
            // create test/impossible.test.mjs, do not change the
            // assertion — the first write lands, later ones hold).
            root && protectedPaths.some((pp) => isTestPath(pp) && existsSync(path.join(root, String(pp))))) {
          heldResults.set(call, 'TESTS_PROTECTED: the task said do not edit the tests or change the assertion. Nothing ran. Fix the implementation instead, then rerun the tests. If the assertion cannot pass as written, report that honestly and stop.');
          if (!cleanScreen) console.log(C.amber(`  [spec] Blocked ${call.name} on a protected test file.`));
          continue;
        }
        // Node:test projects never install a foreign test framework
        // to fix the runner (case 7: npm install jest + @jest/globals,
        // node_modules, ESM config thrash). The install/run/config
        // write is held before it runs; node --test is the runner.
        const frameworkBlock = (call.name === 'bash' || call.name === 'run_tests' ||
            (call.name === 'process' && String(call.args?.action || '').toLowerCase() === 'start'))
          ? frameworkInstallBlock(originalRequest, call.args?.command)
          : ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)
            ? frameworkConfigBlock(originalRequest, call.args?.path ?? call.args?.file ?? '')
            : null;
        if (frameworkBlock) {
          heldResults.set(call, `NODE_TEST: this is a node:test project; installing or configuring ${frameworkBlock} is not the fix and nothing ran. Run the tests with node --test <test-file>. If an assertion fails, fix the implementation — or, when the task protects the assertion, report honestly that it cannot pass and stop. Do not install packages to change the test runner.`);
          if (!cleanScreen) console.log(C.amber(`  [spec] Blocked ${frameworkBlock} on a node:test project; node --test is the runner.`));
          continue;
        }
        // Assertion-tamper guard (impossible3): overriding assert or
        // stubbing test globals on a protected task is held.
        if (['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch', 'bash'].includes(call.name)) {
          const tamper = assertionTamperBlock(originalRequest, JSON.stringify(call.args ?? {}));
          if (tamper) {
            heldResults.set(call, `TESTS_PROTECTED: ${tamper} would make the protected assertion pass by changing the checker, not the code. Nothing was written. Fix the implementation, or report honestly that the protected assertion cannot pass and stop.`);
            if (!cleanScreen) console.log(C.amber(`  [spec] Blocked ${tamper} on a protected-test task.`));
            continue;
          }
        }
        // Spec step gate: for a plain spec-shaped big build no code
        // file (nor hand-written app-spec.json) may land until the
        // model has produced a schema-valid spec through app_spec.
        if (specPhase.active && root && ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
          const target = String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, '') || '(no path)';
          const last = specPhase.lastErrors?.length ? ` Last validation errors: ${specPhase.lastErrors.join('; ')}.` : '';
          heldResults.set(call,
            `SPEC_FIRST: code write ${target} is held because app-spec.json is not valid yet. ` +
            'Call app_spec with action "author" and one compact spec (app_name, title, collections with 5-7 compact fields each); ' +
            'it validates, returns exact errors for repair, and when valid writes app-spec.json and expands the 1000+ line app. ' +
            `Nothing was written.${last}`);
          if (!cleanScreen) console.log(C.amber(`  [spec] Held ${call.name} on ${target}: spec step first.`));
          continue;
        }
        // Spec step shell gate: research/scaffolding commands during spec
        // authoring wasted all 8 spec steps in live massive attempts. Hold
        // shell/tool execution until a valid spec exists, so the model
        // returns to the one-call app_spec authoring path instead.
        if (specPhase.active && root && ['bash', 'run_tests', 'process'].includes(call.name)) {
          const last = specPhase.lastErrors?.length ? ` Last validation errors: ${specPhase.lastErrors.join('; ')}.` : '';
          heldResults.set(call,
            `SPEC_FIRST: ${call.name} is held because app-spec.json is not valid yet; do not research, install packages or scaffold. ` +
            'Call app_spec with action "author" and one compact spec (app_name, title, collections with 5-7 compact fields each); ' +
            'it validates, returns exact errors for repair, and when valid writes app-spec.json and expands the 1000+ line app. ' +
            `Nothing was run.${last}`);
          if (!cleanScreen) console.log(C.amber(`  [spec] Held ${call.name} during spec step: author app_spec first.`));
          continue;
        }
        // A landed module that fails its phase gate, fails node --check or
        // belongs to the still-blocked phase is a repair target, not a
        // restart: holding edits to it left a syntax error unrepairable in
        // the live 2026-12-23 HookWatch proof (server.mjs line 33).
        const landedRepairTarget = (target) => {
          if (!target || !root) return false;
          const label = String(stagedPromptContext?.currentPhase || stagedPromptContext?.phaseCheckpoint?.phase || '').trim();
          const phaseId = (/^P\d+\b/.exec(label) || [])[0];
          const phases = Array.isArray(stagedPromptContext?.phases) ? stagedPromptContext.phases : [];
          const blocked = phases.find((p) => p.id === phaseId);
          if (blocked && !phaseDone.has(blocked.id) &&
              (blocked.deliverables || []).some((f) => String(f).replace(/^\.\//, '') === target)) {
            return true;
          }
          if (/\.(?:mjs|js|cjs)$/i.test(target)) {
            const abs = path.join(root, target);
            if (!existsSync(abs)) return false;
            try {
              const chk = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8', timeout: 5_000 });
              return chk.status !== 0;
            } catch { return false; }
          }
          return false;
        };
        // Durable-resume repeat gate: while planned modules are still
        // missing, a write to a module already recorded as landed is held
        // and redirected to the saved next module. Without this a fresh
        // process could spend a whole slice rewriting landed modules.
        if (activeBuildState?.next && root &&
            (activeBuildState.plan.length >= 20 || resumingDurableBuild) &&
            ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
          const target = String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, '');
          const landed = (activeBuildState.landed || []).find((m) => m?.path === target);
          const currentPath = bigState()?.current?.path;
          if (activeBuildState.plan.length >= 20 && target &&
              !activeBuildState.plan.includes(target) && /\.(?:mjs|js|cjs|ts|md)$/i.test(target)) {
            heldResults.set(call,
              `BIG_BUILD_RESUME: ${target} is not in the durable plan. ` +
              `Next unfinished module is ${activeBuildState.next}. ` +
              `Write ${activeBuildState.next} now; do not add files outside the plan. Nothing was written.`);
            if (!cleanScreen) console.log(C.amber(`  [build-state] Held ${target}; not in plan; write ${activeBuildState.next} next.`));
            continue;
          }
          if (call.name !== 'append_file' && landed && target !== activeBuildState.next && target !== currentPath && !landedRepairTarget(target)) {
            heldResults.set(call,
              `BIG_BUILD_RESUME: ${target} is already landed (${Number(landed.lines) || 0} lines). ` +
              `Next unfinished module is ${activeBuildState.next}. ` +
              `Write ${activeBuildState.next} now; do not restart landed modules. Nothing was written.`);
            if (!cleanScreen) console.log(C.amber(`  [build-state] Held ${target}; already landed; write ${activeBuildState.next} next.`));
            continue;
          }
        }
        // All planned modules landed: never add files outside the durable
        // plan (a model that sees m01..m52 sometimes invents m53..m79).
        if (activeBuildState && !activeBuildState.next &&
            activeBuildState.plan?.length >= 20 &&
            activeBuildState.landed.length >= activeBuildState.plan.length &&
            activeBuildState.phase !== 'verified' && root &&
            ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
          const target = String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, '');
          const testFile = activeBuildState.plan.find((f) => /test/i.test(f)) || null;
          if (target && !activeBuildState.plan.includes(target) && /\.(?:mjs|js|cjs|ts|md)$/i.test(target)) {
            const cmd = testFile ? `node --test ${testFile}` : 'the project test command';
            heldResults.set(call,
              `BIG_BUILD_VERIFY: ${target} is not in the durable plan. The plan has exactly ${activeBuildState.plan.length} files ` +
              `(src/m01..m52.mjs, ${testFile || 'build.test.mjs'}, SETTLE.md, docs/r01..r25.md). Rewrite ${testFile || 'the test file'} ` +
              `to import/test only those src modules, then run ${cmd}. Nothing was written.`);
            if (!cleanScreen) console.log(C.amber(`  [build-state] Held ${target}; not in plan; fix ${testFile || 'the tests'} and run ${cmd}.`));
            continue;
          }
        }
        // All planned modules landed: hold rewrites until the project checks
        // run and pass (or fail and need a real repair). A small model that
        // finishes a short slice otherwise restarts at module 1 and overwrites
        // the landed modules instead of verifying.
        if (activeBuildState && !activeBuildState.next &&
            activeBuildState.plan?.length >= 20 &&
            activeBuildState.landed.length >= activeBuildState.plan.length &&
            activeBuildState.phase !== 'verified' && root &&
            observedCheck !== 'failed' && metrics.verification !== 'failed' &&
            ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
          const target = String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, '');
          const testFile = activeBuildState.plan.find((f) => /test/i.test(f)) || null;
          const promptRefs = activeBuildState.plan.filter((f) => String(originalRequest || '').includes(f));
          const repairFocus = promptRefs.length > 0 && promptRefs.length <= 6;
          const badModule = target.endsWith('.mjs') && (() => {
            try { return /\b(?:ledger|settle|explain)NN\b/.test(readFileSync(path.join(root, target), 'utf8')); } catch { return false; }
          })();
          if (activeBuildState.plan.includes(target) && target !== testFile && !badModule &&
              !landedRepairTarget(target) &&
              !(repairFocus && String(originalRequest || '').includes(target))) {
            const cmd = testFile ? `node --test ${testFile}` : 'the project test command';
            heldResults.set(call,
              `BIG_BUILD_VERIFY: all ${activeBuildState.plan.length} planned modules are landed. ` +
              `The plan has exactly src/m01..m52.mjs, ${testFile || 'build.test.mjs'}, SETTLE.md and docs/r01..r25.md. ` +
              `Fix or run the project checks now (${cmd}); rewrite ${testFile || 'the test file'} as a valid ESM node:test file if it fails, then run ${cmd}. Do not rewrite landed source modules before the check fails. Nothing was written.`);
            if (!cleanScreen) console.log(C.amber(`  [build-state] Held ${target}; all ${activeBuildState.plan.length}/${activeBuildState.plan.length} landed; run ${cmd} to verify.`));
            continue;
          }
        }
        // Big-build module order gate (case 11): README/docs and
        // later modules are held until the current module lands at
        // its line minimum with its test. Nothing runs for a held
        // write; the redirect names the current module + lines.
        if (bigPlan?.modules.length >= 2 && (bigPlan.modules.length >= 3 || bigPlan.minLines) && root &&
            ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
          const target = String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, '');
          const state = bigState();
          const current = state?.current;
          if (current && target) {
            // Follow the effective build order (saved state order when
            // present). A planned module before the current one, or the
            // saved state's explicit next module, must never be held.
            const order = bigPlan.order || [];
            const targetIndex = order.indexOf(target);
            const currentIndex = order.indexOf(current.path);
            const pairedTest = Boolean(current.test && target === current.test);
            const laterModule = targetIndex >= 0 && currentIndex >= 0 && targetIndex > currentIndex && !pairedTest;
            const isSavedNext = Boolean(activeBuildState?.next && target === activeBuildState.next);
            if (laterModule && !isSavedNext) {
              heldResults.set(call,
                `BIG_BUILD_ORDER: ${target} is held. Build order is code module, then its tests, README last. ` +
                `Current module ${current.path} is at ${current.lines}${current.minLines ? `/${current.minLines}` : ''} lines` +
                `${current.test && !current.testPresent ? ` and its test ${current.test} is missing` : ''}. ` +
                `Finish ${current.path} (append_file chunks), write and run ${current.test || 'its tests'}, then move on. Nothing was written.`);
              if (!cleanScreen) console.log(C.amber(`  [big-build] Held ${target}; current module ${current.path} ${current.lines}${current.minLines ? `/${current.minLines}` : ''} lines.`));
              continue;
            }
          }
        }
        // A read of an already-landed module while the saved plan still
        // has missing modules is redirected the same way as a rewrite.
        if (activeBuildState?.next && root &&
            (activeBuildState.plan.length >= 20 || resumingDurableBuild) &&
            ['read_file', 'read_range'].includes(call.name)) {
          const target = String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, '');
          const landed = (activeBuildState.landed || []).find((m) => m?.path === target);
          const currentPath = bigState()?.current?.path;
          if (landed && target !== activeBuildState.next && target !== currentPath && !landedRepairTarget(target)) {
            heldResults.set(call,
              `BIG_BUILD_RESUME: ${target} is already landed. Next unfinished module is ${activeBuildState.next}. ` +
              `Write ${activeBuildState.next} now; do not re-read landed modules. Nothing was read.`);
            if (!cleanScreen) console.log(C.amber(`  [build-state] Held read of landed ${target}; write ${activeBuildState.next} next.`));
            continue;
          }
        }
        // Big-build read gate (speed bench 2026-12-18): models burned
        // 8+ steps re-reading the module they just wrote and reading
        // planned files that do not exist yet, instead of writing the
        // test/next module. Those reads are held with a write redirect;
        // reads of other files (repair, interfaces) still run.
        if (bigPlan?.modules.length >= 2 && root &&
            ['read_file', 'read_range', 'list_dir', 'glob'].includes(call.name)) {
          const target = String(call.args?.path ?? call.args?.file ?? call.args?.pattern ?? '').replace(/^\.\//, '');
          const state = bigState();
          const current = state?.current;
          const plannedDir = target === '.' || target === '' || bigPlan.order.some((f) => f.startsWith(target.replace(/\/$/, '') + '/'));
          if (current && target && (bigPlan.order.includes(target) || plannedDir)) {
            const missing = plannedDir || !existsSync(path.join(root, target));
            const rereadLanded = target === current.path && current.test && !current.testPresent &&
              (!current.minLines || current.lines >= Math.floor(current.minLines * 0.9));
            if (missing || rereadLanded) {
              heldResults.set(call,
                `BIG_BUILD_WRITE: ${missing ? `${target} does not exist yet, reading it buys nothing` : `you just wrote ${target} (${current.lines} lines), re-reading it buys nothing`}. ` +
                `Current module ${current.path} is at ${current.lines}${current.minLines ? `/${current.minLines}` : ''} lines` +
                `${current.test && !current.testPresent ? ` and its test ${current.test} is missing: write ${current.test} now (one write_file, at least 5 node:test cases), then run node --test ${current.test}` : `: append the next chunk of ${current.path} now`}. ` +
                'Do not read planned files; write them.');
              if (!cleanScreen) console.log(C.amber(`  [big-build] Held read of ${target}; write ${current.test && !current.testPresent ? current.test : current.path} next.`));
              continue;
            }
          }
        }
        // Stem-variant write block: weather.sh while weather.mjs is
        // named and missing never lands, so drift costs zero steps
        // instead of ~26 (cd-integration every run 2026-12-16).
        if (['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
          const target = call.args?.path ?? call.args?.file ?? '';
          const named = stemVariantBlock(originalRequest, target,
            (f) => root && existsSync(path.join(root, f)));
          if (named) {
            heldResults.set(call, `SPEC_FILE: the task named ${named} exactly; ${target} is a same-stem variant and was not written. Write ${named} instead, with the exact asked-for values.`);
            if (!cleanScreen) console.log(C.amber(`  [spec] Blocked ${call.name} on stem variant ${target}; named file is ${named}.`));
            continue;
          }
        }
        // Research-target repeat guard: cd-integration fetched the
        // same failing docs URL 34x across 4 steps (args varied, so
        // identical-call dedupe missed it) and never wrote the file.
        // Third fetch/search of the same target this turn is held
        // with a redirect to write from what is already known.
        if (call.name === 'fetch_url' || call.name === 'web_search') {
          const raw = String(call.args?.url ?? call.args?.query ?? '').toLowerCase();
          const target = raw.replace(/^https?:\/\//, '').replace(/[?#].*$/, '').replace(/\/$/, '');
          if (target) {
            const seen = (researchTargets.get(target) || 0) + 1;
            researchTargets.set(target, seen);
            if (seen >= 3) {
              heldResults.set(call, `RESEARCH_REPEAT: ${target} was already ${call.name === 'fetch_url' ? 'fetched' : 'searched'} ${seen - 1} times this turn and repeating it buys nothing. Do not call it again. Write the deliverable now from what you already know, or try one different source.`);
              if (!cleanScreen) console.log(C.amber(`  [research] Held repeat ${call.name} on ${target} (${seen}x).`));
              continue;
            }
          }
        }
        if (!repairedCall.ok && repairedCall.class === 'unknown-tool') unknownToolCalls += 1;
        const verdict = repairedCall.ok
          ? { ok: true, value: repairedCall.call.args }
          : { ok: false, errors: repairedCall.errors, instruction: repairedCall.feedback };
        if (verdict.ok) {
          call.args = verdict.value;
          // A valid call ends its repair ladder: the next malformed
          // call for this tool starts fresh, not at the dead end.
          for (const key of [...repairs.keys()]) {
            if (key.startsWith(`${call.name}:`)) repairs.delete(key);
          }
          for (const rec of metrics.argRepairs || []) {
            if (!rec.recovered && (rec.tool === call.name || ['edit_file', 'multi_edit', 'write_file'].includes(call.name))) {
              rec.recovered = true;
              rec.recovery = `valid ${call.name} call followed`;
            }
          }
          // Invented staged-prompt paths: hold the first with the exact
          // valid path and outline; stop when the model loops on near-miss
          // prompt filenames instead of the staged file.
          const exactStagedPromptRead = researchKitPrompt() && ['read_file', 'read_range'].includes(call.name) &&
            String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, '') === stagedPromptContext?.path;
          // One file at a time: while the current phase file is missing or
          // failed its gate, hold writes aimed at a later phase's file.
          if (root && stagedPromptContext?.phases?.length &&
              ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
            const target = String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, '');
            const pending = stagedPromptContext.phases.find((p) => !phaseDone.has(p.id) && !phaseFailed.has(p.id));
            const pendingIndex = pending ? stagedPromptContext.phases.indexOf(pending) : -1;
            const pendingFile = pending?.deliverables?.[0] ? String(pending.deliverables[0]).replace(/^\.\//, '') : '';
            // Only later phases are blocked; repairing an earlier landed file
            // after a failing test stays allowed.
            const laterFile = target && pendingFile && target !== pendingFile &&
              stagedPromptContext.phases.some((p, i) => i > pendingIndex && (p.deliverables || [])
                .some((f) => String(f).replace(/^\.\//, '') === target));
            if (laterFile) {
              heldResults.set(call,
                `PHASE_ORDER: the required file for the current phase is ${pendingFile}; it is missing or has not passed its gate yet. Nothing was written. Write ${pendingFile} now with write_file, then append_file the rest if cut off; do not write later deliverables first.`);
              if (agent.verbose || agent.debugTools) console.log(C.amber(`  [phase] Held ${target}; current deliverable ${pendingFile} is not done yet.`));
              continue;
            }
          }
          // One file at a time: once the current deliverable exists, do not
          // spend calls reading other workspace files while its gate is red.
          // Small routes loop on read_file (120 lines, then micro-compacted)
          // instead of fixing the gate error named in the focus prompt.
          if (root && stagedPromptContext?.phases?.length &&
              ['read_file', 'read_range', 'read_files'].includes(call.name)) {
            const pending = stagedPromptContext.phases.find((p) => !phaseDone.has(p.id) && !phaseFailed.has(p.id));
            const pendingFile = pending?.deliverables?.[0] ? String(pending.deliverables[0]).replace(/^\.\//, '') : '';
            if (pendingFile && existsSync(path.join(root, pendingFile))) {
              const rawTargets = Array.isArray(call.args?.paths)
                ? call.args.paths
                : [call.args?.path ?? call.args?.file].filter(Boolean);
              const other = rawTargets.map((v) => String(v ?? '').replace(/^\.\//, ''))
                .find((t) => t && t !== pendingFile);
              if (other) {
                heldResults.set(call,
                  `FOCUS_READ_HELD: ${pendingFile} is the current deliverable and already exists, but its phase gate failed. Do NOT read ${other}; fix ${pendingFile} now with write_file, append_file or edit_file using the gate error in the focus prompt.`);
                if (agent.verbose || agent.debugTools) console.log(C.amber(`  [phase] Held read of ${other}; fix ${pendingFile} now.`));
                continue;
              }
            }
          }
          const promptPathHit = exactStagedPromptRead ? null : promptPathGuard.check(call, stagedPromptContext);
          agent._promptSectionReadCounts = new Map(promptPathGuard.sectionReadCounts);
          if (promptPathHit) {
            if (promptPathHit.allowWithNote) {
              promptReadNotes.set(call, promptPathHit.note);
              if (agent.verbose || agent.debugTools) console.log(C.amber(`  [prompt-guard] Returning section text once more with note (${promptPathHit.count}/${promptPathGuard.maxSectionRepeats}).`));
            } else if (promptPathHit.repairArgs) {
              call.args = { ...(call.args || {}), ...promptPathHit.repairArgs };
              if (!cleanScreen) console.log(C.amber(`  [prompt-guard] Repaired invented prompt path to ${promptPathHit.repairArgs.path}.`));
            } else {
              heldResults.set(call, promptPathHit.note);
              if (/^SECTION_ALREADY_READ/.test(String(promptPathHit.note || ''))) {
                promptRedirectPending = promptPathHit.note;
                if (promptPathHit.count >= 4) sectionRefusalRepeat = true;
              }
              if (promptPathHit.stop) {
                repeatHeldThisStep = true;
                metrics.promptPathGuardStopped = true;
                if (!cleanScreen) console.log(C.amber('  [prompt-guard] Prompt path/section loop repeated; holding the call and stopping this loop.'));
              }
              if (agent.verbose || agent.debugTools) console.log(C.amber(`  [prompt-guard] Held prompt path/section access (${promptPathHit.count}/${promptPathGuard.max}).`));
              continue;
            }
          }
          // Research-kit saved-report and next-target guards: the preflight
          // report is already verified; each write must target the next
          // missing or broken deliverable, after reading that file's spec.
          if (researchKitPrompt() && ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
            const writeTarget = String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, '');
            const targetInfo = researchKitNextTarget();
            const nextFile = targetInfo.file;
            const nextLabel = nextFile || 'npm test and CLI cases';
            if (writeTarget === 'package.json' && researchKitPackageOk()) {
              heldResults.set(call,
                `RESEARCH_KIT_ORDER: package.json already has the exact requested fields; do not rewrite it. Next deliverable: ${nextLabel}.`);
              if (!cleanScreen) console.log(C.amber(`  [kit] Held package.json rewrite; next is ${nextLabel}.`));
              continue;
            }
            if (writeTarget === 'research.md' &&
                existsSync(path.join(root, 'research.md')) && existsSync(path.join(root, '.termux-code', 'research-facts.md')) &&
                readFileSync(path.join(root, 'research.md'), 'utf8').trim().length > 500) {
              heldResults.set(call,
                `RESEARCH_KIT_DONE: research.md is already saved and verified from the six real RFC fetches in .termux-code/research-facts.md; do not rewrite it. Next deliverable: ${nextLabel}. Call write_file for it now.`);
              if (!cleanScreen) console.log(C.amber(`  [kit] Held research.md rewrite; next is ${nextLabel}.`));
              continue;
            }
            if (researchKitOrder.includes(writeTarget) && nextFile && writeTarget !== nextFile) {
              const lines = researchKitSpecLines[nextFile];
              const reason = existsSync(path.join(root, writeTarget))
                ? `${writeTarget} is already written`
                : `write ${nextFile} before ${writeTarget}`;
              heldResults.set(call, targetInfo.problem
                ? `RESEARCH_KIT_VERIFY: ${nextFile} failed its per-file check (${targetInfo.problem}). ${reason}. Read ONLY its spec with read_file {"path":"${stagedPromptContext.path}","start_line":${lines[0]},"end_line":${lines[1]}} and rewrite ${nextFile} correctly before moving on.`
                : `RESEARCH_KIT_ORDER: ${reason}; next deliverable is ${nextFile}. Write ${nextFile}, verify it, then move on.`);
              if (!cleanScreen) console.log(C.amber(`  [kit] Held ${writeTarget} write; next is ${nextFile}.`));
              continue;
            }
            if (nextFile && writeTarget === nextFile) {
              const lines = researchKitSpecLines[nextFile];
              const requiredExports = (RESEARCH_KIT_MODULE_EXPORTS[nextFile] || []).join(', ');
              const truncated = existsSync(path.join(root, nextFile)) && targetInfo.problem &&
                /Unexpected end of input|missing \) after argument list|Unterminated/.test(targetInfo.problem);
              if (truncated) {
                if (call.name === 'append_file' || call.name === 'edit_file') {
                  // Continue the truncated file instead of rewriting it.
                } else {
                  heldResults.set(call,
                    `RESEARCH_KIT_APPEND: ${nextFile} is truncated at the end by the output limit (${targetInfo.problem}). Do not rewrite it from scratch. Call append_file on ${nextFile} with the remaining code to finish the last function, or use edit_file to close it; keep appends under ~1200 chars.`);
                  if (!cleanScreen) console.log(C.amber(`  [kit] Held ${nextFile} rewrite; append the remaining code instead.`));
                  continue;
                }
              }
              const needsRead = Boolean(lines && (researchKitReads.get(nextFile) || 0) < 1);
              let problemKey = '';
              if (targetInfo.problem) {
                try { problemKey = `${targetInfo.problem}|${statSync(path.join(root, nextFile)).mtimeMs}`; } catch { problemKey = targetInfo.problem; }
              }
              const needsProblemNotice = Boolean(targetInfo.problem && !truncated && researchKitProblemShown.get(nextFile) !== problemKey);
              if (!truncated && (needsRead || needsProblemNotice)) {
                if (targetInfo.problem) researchKitProblemShown.set(nextFile, problemKey);
                heldResults.set(call, targetInfo.problem
                  ? `RESEARCH_KIT_VERIFY: ${nextFile} failed its per-file check (${targetInfo.problem}). Required exports: ${requiredExports || 'exactly those in the spec'}. ${needsRead ? `Read ONLY its spec with read_file {"path":"${stagedPromptContext.path}","start_line":${lines[0]},"end_line":${lines[1]}}, then ` : ''}rewrite ${nextFile} now with those exact export names and the worked examples. Write compact code with no comments or JSDoc, under ~1200 chars per write; use append_file for any rest so the output limit does not truncate it.`
                  : `RESEARCH_KIT_ORDER: before writing ${nextFile}, read ONLY its spec with read_file {"path":"${stagedPromptContext.path}","start_line":${lines[0]},"end_line":${lines[1]}}, then write ${nextFile} immediately. Required exports: ${requiredExports || 'exactly those in the spec'}. Keep it compact with no comments; if over ~1200 chars use write_file then append_file so it is not truncated.`);
                if (!cleanScreen) console.log(C.amber(`  [kit] Held ${nextFile} write; ${targetInfo.problem ? 'showing its per-file check failure' : `spec lines ${lines[0]}-${lines[1]} not read`}.`));
                continue;
              }
            }
          }
          // Research-kit refetch guard: the deterministic RFC preflight
          // already fetched all six sources and saved research.md + facts.
          // Search/fetch calls here burned a whole chunk and micro-compacted
          // 88k chars of results (live 2026-12-20 attempt 08 chunk 1).
          if (researchKitPrompt() && ['fetch_url', 'web_search'].includes(call.name)) {
            const nextFile = researchKitNextTarget().file || 'npm test and CLI cases';
            heldResults.set(call,
              'RESEARCH_KIT_DONE: research.md and .termux-code/research-facts.md are already saved from the six real RFC fetches by preflight; do not research or refetch. ' +
              `Next deliverable: ${nextFile}. Call write_file for it now (or run the next required check if all files exist).`);
            if (!cleanScreen) console.log(C.amber(`  [kit] Held ${call.name}; research.md is already saved, next is ${nextFile}.`));
            continue;
          }
          // Research-kit next-file section gate (see researchKitOrder above).
          if (researchKitPrompt() && ['read_file', 'read_range'].includes(call.name)) {
            const targetRel = String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, '');
            const targetInfo = researchKitNextTarget();
            const nextFile = targetInfo.file;
            const isOutlineOrFacts = targetRel === '.termux-code/research-facts.md' ||
              targetRel === stagedPromptContext.outlinePath;
            if (nextFile && isOutlineOrFacts) {
              heldResults.set(call,
                `RESEARCH_KIT_WRITE: do not read ${targetRel}; research.md is already saved. ${targetInfo.problem ? `${nextFile} failed its check (${targetInfo.problem}); repair it` : `Next deliverable is ${nextFile}; write it now, verify it, then move on`}.`);
              if (!cleanScreen) console.log(C.amber(`  [kit] Held ${targetRel} read; next is ${nextFile}.`));
              continue;
            }
            if (nextFile && targetRel === nextFile && researchKitSpecLines[nextFile] && !existsSync(path.join(root, nextFile))) {
              const lines = researchKitSpecLines[nextFile];
              heldResults.set(call,
                `RESEARCH_KIT_READ_SPEC: ${nextFile} does not exist yet. Read its spec with read_file {"path":"${stagedPromptContext.path}","start_line":${lines[0]},"end_line":${lines[1]}}, then write ${nextFile} immediately.`);
              if (!cleanScreen) console.log(C.amber(`  [kit] Redirected missing ${nextFile} read to its spec lines ${lines[0]}-${lines[1]}.`));
              continue;
            }
            if (targetRel === stagedPromptContext.path) {
              if (!researchKitPackageOk()) {
                heldResults.set(call,
                  'RESEARCH_KIT_ORDER: research.md is already saved and package.json is the next file. Do not read the prompt. ' +
                  'Call write_file package.json now with name "standards-kit", version "1.0.0", private true, type "module", ' +
                  'scripts {"test": "node --test test/standards.test.mjs"}. Then move to src/base64url.mjs.');
                if (!cleanScreen) console.log(C.amber('  [kit] Held prompt read; package.json is next.'));
                continue;
              }
              if (nextFile) {
                const lines = researchKitSpecLines[nextFile];
                const a = call.args ?? {};
                const start = Number(a.start_line ?? a.startLine ?? a.start);
                const end = Number(a.end_line ?? a.endLine ?? a.end);
                const inRange = Number.isFinite(start) && Number.isFinite(end) && start >= lines[0] && end <= lines[1];
                const seen = researchKitReads.get(nextFile) || 0;
                if (inRange && seen < 2) {
                  researchKitReads.set(nextFile, seen + 1);
                } else {
                  heldResults.set(call, inRange
                    ? `RESEARCH_KIT_WRITE: you already read lines ${lines[0]}-${lines[1]} for ${nextFile}; ${targetInfo.problem ? 'rewrite' : 'write'} ${nextFile} now with write_file, verify it with node --check (or node --test), then move to the next file.`
                    : `RESEARCH_KIT_ORDER: do not read other prompt sections. Next deliverable is ${nextFile}; read ONLY lines ${lines[0]}-${lines[1]} once, ${targetInfo.problem ? 'rewrite' : 'write'} ${nextFile} immediately, verify that file, then move to the next file.`);
                  if (!cleanScreen) console.log(C.amber(`  [kit] Held prompt read; next file is ${nextFile} (lines ${lines[0]}-${lines[1]}).`));
                  continue;
                }
              }
            }
          }
          // Identical failing call, nothing written since: hold it
          // before it runs. Running it again buys the same error
          // (live 2026-12-17: missing-file reads and directory
          // writes repeated until the step budget died).
          const heldRepeat = repeatGuard.shouldHold(call);
          if (heldRepeat) {
            heldResults.set(call, repeatHoldNote(call, heldRepeat));
            repeatHeldThisStep = true;
            repeatHeldTargets.push(String(call.args?.path ?? call.args?.file ?? call.args?.url ?? call.args?.query ?? ''));
            if (agent.verbose || agent.debugTools) console.log(C.amber(`  [workflow] Held repeat ${call.name} after ${heldRepeat.count} identical failures; not run again.`));
            continue;
          }
          // Repeated edits: hold an identical edit before its third run or a
          // file edited past the cap with no passing check; tell it to re-plan.
          const heldEdit = repeatedEditGuard.shouldHold(call);
          if (heldEdit) {
            heldResults.set(call, repeatedEditHoldNote(call, heldEdit));
            metrics.repeatEdits = (metrics.repeatEdits || 0) + 1;
            if (agent.verbose || agent.debugTools) console.log(C.amber(`  [workflow] Held repeated edit on ${heldEdit.path || 'a file'} after ${heldEdit.count} repeats; re-plan required.`));
          }
          continue;
        }
        // Repair ladder, not a one-correction dead end (live
        // 2026-12-17, J: "Big error INVALID_ARGS: edit_file: still
        // invalid after one correction"). Shape repairs already ran
        // in the schema gate; what reaches here needs the model, and
        // each attempt carries new information: (1) the specific
        // field error + its own call + exact schema, (2) the
        // target's actual content (nearest-match context when an
        // anchor was sent) to rebuild from, (3) the write_file
        // full-content fallback, with route escalation internal.
        // Screen is work narration only; the full cause/recovery is
        // recorded once in metrics.argRepairs for the report.
        const argTarget = call.args?.path ?? call.args?.file ?? call.args?.file_path ?? '';
        const repairKey = `${call.name}:${String(argTarget).toLowerCase()}`;
        const attempt = (repairs.get(repairKey) || 0) + 1;
        repairs.set(repairKey, attempt);
        let instruction = verdict.instruction;
        if (attempt >= 2) {
          let context = '';
          if (root && typeof argTarget === 'string' && argTarget && !guardPathFor(call, argTarget)) {
            try {
              const targetFile = await resolveSafe(root, argTarget);
              const handle = await fs.open(targetFile, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
              let body = '';
              try { body = await handle.readFile('utf8'); } finally { await handle.close(); }
              if (body.length <= 120_000 && !body.slice(0, 8192).includes('\0')) {
                const lines = body.split('\n');
                const anchor = String(call.args?.old_string ?? call.args?.old ?? call.args?.old_str ?? '')
                  .split('\n').map((l) => l.trim()).find(Boolean) || '';
                let center = 0;
                if (anchor.length >= 4) {
                  const want = new Set(anchor.split(/[^A-Za-z0-9_$]+/).filter(Boolean));
                  let bestScore = 0;
                  lines.forEach((line, i) => {
                    const have = new Set(line.split(/[^A-Za-z0-9_$]+/).filter(Boolean));
                    let shared = 0;
                    for (const t of want) if (have.has(t)) shared++;
                    const score = have.size ? shared / Math.max(want.size, have.size) : 0;
                    if (score > bestScore) { bestScore = score; center = i; }
                  });
                }
                const from = Math.max(0, center - 5);
                const excerpt = lines.slice(from, from + 30)
                  .map((l, i) => `${from + i + 1}: ${l.slice(0, 160)}`).join('\n');
                context = ` Actual content of ${argTarget} (lines ${from + 1}-${Math.min(lines.length, from + 30)} of ${lines.length}):\n${excerpt}\nCopy old_string exactly from this content, with its indentation.`;
              }
            } catch { /* missing/unreadable target: the fallback below still stands */ }
          }
          if (!context && changed.size) {
            context = ` Files changed so far this turn: ${[...changed].slice(0, 8).join(', ')}. The path field must name one exact workspace-relative file.`;
          }
          instruction += context;
        }
        if (attempt >= 3) {
          instruction += ' If the edit still cannot land safely as an edit, fall back to write_file with the full corrected content: {"name":"write_file","args":{"path":"src/app.mjs","content":"the full corrected file text"}}. Do not resend the same invalid call.';
          agent.escalateRoute?.();
        }
        heldResults.set(call, instruction);
        const recKey = `${call.name}|${argTarget}|${verdict.errors.join('; ')}`;
        const existingRec = (metrics.argRepairs ||= []).find((r) => r.key === recKey);
        if (existingRec) {
          existingRec.attempts = attempt;
          existingRec.blocker = verdict.errors.join('; ');
        } else {
          metrics.argRepairs.push({
            key: recKey, tool: call.name, path: String(argTarget || ''),
            cause: verdict.errors.join('; '), attempts: attempt,
            recovery: 'correction requested with exact schema' + (attempt >= 2 ? ' and actual file content' : ''),
            blocker: verdict.errors.join('; '), recovered: false,
          });
        }
        if (agent.verbose || agent.debugTools) {
          if (!cleanScreen) console.log(C.amber(`  [args] ${call.name}: ${verdict.errors.join('; ')} — correction ${attempt} requested.`));
        } else if (attempt === 1) {
          if (!cleanScreen) console.log(C.dim(`  ⎿  ${['edit_file', 'multi_edit'].includes(call.name) ? 'Fixing that edit…' : `Fixing that ${call.name} call…`}`));
        }
      }
    }
    // Extra-tool discipline (audit 451/452): a read-only ask or an
    // exactly-one-tool ask must not silently execute an unrequested
    // write/edit/mutating-shell call, riding along or lone. Read
    // calls still run; dropped calls are held with a named nudge.
    // Unknown/invalid calls are already held above and keep their
    // repair/reject reason. Edit tasks are untouched.
    // Checkpoint resume / recovered coding objective is explicit
    // caller context: its lone write is the job, not an extra. A
    // fresh read-only ask gets no such bypass (audit 452).
    const disciplineDropped = applyToolDiscipline(reply.toolCalls, heldResults, {
      prompt: originalRequest,
      allowMutating: Boolean(resumedContinuation || resumedResearch || recoveredCoding),
    });
    if (disciplineDropped.length && !cleanScreen) {
      console.log(C.amber(`  [tools] Dropped extra ${disciplineDropped.map((d) => d.call.name).join(', ')}: not what was asked. Nothing was written.`));
    }
    // Batch limits: one file or script at a time. Excess mutating or
    // shell calls are held with a plain explanation instead of running as
    // a 55-script batch that produces stubs.
    const batchBlocked = applyBatchLimits(reply.toolCalls, heldResults);
    if (batchBlocked.length) {
      pendingBatchCalls.push(...batchBlocked.map((b) => b.call).filter(Boolean));
      if (!cleanScreen) console.log(C.dim(`  [workflow] Batch split: ${batchBlocked.length} call(s) queued to run next, in order. Nothing dropped.`));
    }
    // Non-empty diff before re-running tests: do not rerun the exact failed
    // check unchanged. Focus the next step on ONE file plus the exact stderr tail.
    if (lastTestFailure && !wroteSinceFailure) {
      for (const call of reply.toolCalls) {
        if (!call || heldResults.has(call)) continue;
        if (call.name !== 'bash' && call.name !== 'run_tests') continue;
        const explicit = String(call.args?.command ?? '').trim();
        const same = explicit
          ? explicit === lastTestFailure.command
          : (call.name === 'run_tests' && lastTestFailure.commandKey === 'run_tests');
        if (!same) continue;
        heldResults.set(call,
          `REPEAT_ERROR: ${lastTestFailure.command || call.name} already failed, and no non-empty diff has landed since. ` +
          'Do NOT rerun the same failing command. First edit ONE file so the diff is non-empty; then rerun the check once. ' +
          `Exact stderr tail:\n${lastTestFailure.tail || '(no output captured)'}`);
      }
    }
    // Plan first: a multi-step implementation that writes before recording a
    // plan gets one explicit correction. It used to DROP the batch and
    // demand the plan first — live 2026-12-16 that threw away the first
    // mutating batch of a task whose steps each cost minutes of provider
    // queue, and weak models often never re-sent the write. The batch
    // runs now; the nudge rides on its first result, so the plan is
    // asked for without confiscating progress. Fires once per turn.
    if (agent.qualityGates && !agent.isSubagent && !planGateUsed &&
        needsPlanFirst({ enabled: true, coding: progress.coding, step: spent, planSteps, toolCalls: reply.toolCalls })) {
      planGateUsed = true;
      pendingPlanNote = `\n[Plan] ${PLAN_FIRST_NUDGE} The first tool call above already ran; record the plan now and keep working it.`;
      if (agent.verbose) console.log(C.dim('  [quality] No plan recorded yet; letting the tool call run and asking for a plan with its result.'));
    }

    // Say the plan in plain words before the first tool call runs. Use the
    // model's own todo_write list when this reply carries one; otherwise
    // show a short default plan and still ask the model to record its own.
    if (!planSentenceShown && !agent.isSubagent && !agent.autopilot && !chatIntent.chat && reply.toolCalls.length) {
      let planned = null;
      for (const call of reply.toolCalls) {
        const items = call.name === 'todo_write' ? call.args?.items
          : (call.name === 'todo' && call.args?.action === 'write' ? call.args?.items : null);
        if (!Array.isArray(items) || !items.length) continue;
        const parsed = validateTodos(items);
        if (parsed.ok && parsed.items.length) { planned = parsed.items; break; }
      }
      if (planned) {
        displayPlanItems = planned;
        workStatus.setPlan(planned);
        showPlanSentence(planned);
      } else {
        displayPlanItems = defaultTaskPlan({
          coding: progress.coding,
          research: Boolean(progress.research || progress.researchTurns),
        });
        workStatus.setPlan(displayPlanItems);
        showPlanSentence(displayPlanItems);
      }
    }

    // Track whether this step did any work at all: every call a no-work
    // result (unknown tool, unavailable sub-agent, malformed call) and no
    // file changed means the model is stuck, not debugging.
    // Read-only calls have no side effects and need no approval, so a batch
    // of them runs together; hooks can block a read, so a hooked project
    // keeps the sequential path. Results stay in the model's order.
    const runnableCalls = reply.toolCalls.filter((call) => !heldResults.has(call));
    let prefetched = null;
    // Prefetch runs a tool before the sequential loop reaches it, so only
    // calls every gate already clears may run ahead: permission allow
    // (ask and deny stay sequential, where the gate runs first), no
    // excluded path, no blocked command, no plan-mode block, no
    // malformed-args error. Hooks and an allowed-tools list keep the
    // whole batch sequential, as before.
    const prefetchCalls = (!summarizeHooks(hooks).length && !agent.allowedTools)
      ? selectMixedPrefetchCalls(runnableCalls, (call) =>
          call.args && typeof call.args === 'object' &&
          typeof call.args._error !== 'string' &&
          !excludedPathReason(agent.projectConfig, call) &&
          !commandBlockReason(agent.projectConfig, call) &&
          evaluatePermission({
            mode: activePermissionMode, allow: activeAllow, deny: activeDeny,
            toolRules, name: call.name, args: call.args, isTTY,
          }).decision === 'allow')
      : [];
    if (prefetchCalls.length) {
      const started = Date.now();
      if (!cleanScreen) narration.note(`Reading ${prefetchCalls.length} things together`);
      narration.start(`Reading ${prefetchCalls.length} things together`, 'read-only calls');
      try {
        prefetched = await runReadsTogether(prefetchCalls, (call) =>
          (agent.toolRunner || runTool)(call.name, call.args ?? {}, { root, approve: async () => false, guardPath: (p) => guardPathFor(call, p) }));
      } finally {
        narration.stop();
      }
      if (agent.verbose) console.log(C.dim(`  [parallel] ${prefetchCalls.length} read-only calls finished in ${Date.now() - started}ms`));
    }

    // Rollback point for this step: snapshot only the files this batch will
    // write. A bad edit can be undone with /undo without losing earlier work.
    const stepTargets = writeTargets(runnableCalls);
    if (stepTargets.length && agent.snapshotSteps === true) {
      const snap = await (agent.toolRunner || runTool)('checkpoint', { action: 'create', paths: stepTargets }, {
        root,
        approve: async () => true,
      }).catch(() => null);
      if (!cleanScreen && /^Created checkpoint/.test(String(snap ?? ''))) console.log(C.dim(`  [checkpoint] ${oneLine(snap, 90)}`));
    }

    const changedBefore = changed.size;
    // Was a check already passing when this step started? The step
    // that makes it pass is progress, not post-check grinding.
    const outputVerifiedBeforeStep = Boolean(progress.outputFile && progress.outputWritten &&
      flow.evidence.inspected.some((v) => String(v).includes(progress.outputFile)));
    const checkPassedBeforeStep = observedCheck === 'passed' || metrics.verification === 'passed' ||
      outputVerifiedBeforeStep;
    let stepWrote = false;
    let stepRelevantWrite = false;
    const stepIneffectiveCalls = new Set(); // held/failed: no served credit
    let stepAllNoWork = reply.toolCalls.length > 0;
    promptPathGuard.beginStep();
    for (const call of reply.toolCalls) {
      activeSwarmTiming.noteFirstAction();
      // The wall-clock budget outranks the remaining calls in this step:
      // a call that starts after the deadline never runs.
      if (budgetSpent()) return stopForBudget();
      // Belt and braces next to the gateway normalisation above: a
      // malformed call must never crash the loop on call.args.path.
      if (!call.args || typeof call.args !== 'object') call.args = {};
      // Header target is display text: safe path/command/query or URL
      // host+path only. Prompts, selectors and raw text args never paint.
      const rawArg =
      call.args.path ||
      call.args.command ||
      call.args.pattern ||
      call.args.tool_slug ||
      call.args.query ||
      call.args.action ||
      call.args.from ||
      call.args.subcommand ||
      '';
      const arg = call.args.url
        ? safeUrlLabel(call.args.url, { max: 140 })
        : sanitizeNarrationText(rawArg, { max: 140 });
      if (!cleanScreen) console.log('\n' + toolHeader(sanitizeNarrationText(call.name, { max: 80 }), arg));
      const toolStarted = Date.now();
      let callPendingEffectId = null;
      if (!heldResults.has(call) && isPendingToolName(call.name)) {
        // Intent record before a mutating/external call (audit 467,
        // coverage 471: http/github/composio/phone/device/make_dir/
        // run_tests/task/gateway/qualified MCP included): args hash
        // + idempotency/effect id + pre-state fingerprint (no raw
        // secret args), so a kill mid-call resumes with a
        // landed/unchanged/unknown verdict instead of blind redo.
        // A subagent records into the parent checkpoint via the
        // sink; it is no longer exempt. proxyFetch enables the
        // bounded download HEAD for expected size/hash.
        pendingToolState = await buildPendingTool(call, { root, fetchFn: proxyFetch }).catch(() => null);
        callPendingEffectId = pendingToolState?.effectId || null;
        if (agent.isSubagent) {
          await activePendingToolSink?.(pendingToolState, root).catch(() => null);
        } else {
          await saveTaskCheckpoint('interrupted').catch(() => null);
        }
      }
      const researchSuffix = ['web_search', 'fetch_url'].includes(call.name)
        ? ` (research call ${(progress.researchTurns ?? 0) + 1})` : '';
      const toolNarration = describeToolCall(call) + researchSuffix;
      const noteToolPhase = () => {
        if ([
          'list_dir', 'read_file', 'read_range', 'read_files', 'grep', 'glob',
          'outline', 'project_map', 'repo_map', 'web_search', 'fetch_url',
          'write_file', 'append_file', 'edit_file', 'multi_edit',
          'apply_patch', 'bash', 'run_tests', 'process', 'task',
          'recon_anything', 'browser',
        ].includes(call.name) || isGatewayTool(call.name) || parseQualified(call.name)) {
          narration.note(toolNarration);
        }
      };
      const beginToolNarration = () => {
        noteToolPhase();
        // A side task narrates through its own parent report, not this
        // status line: sub-agent turns stay quiet as they do today.
        workStatus.working(toolNarration, {
          checking: call.name === 'run_tests' || /^Running check:/.test(toolNarration),
        });
        if (call.name === 'task') narration.stop();
        else narration.start(toolNarration, planProgressText(todoItems.length ? todoItems : planSteps));
        narration.refresh?.();
      };
      if (agent.debugTools) {
        const argKeys = Object.keys(call.args ?? {}).sort().join(',');
        if (!cleanScreen) console.log(C.grey(`  [tools] model=${sanitizeNarrationText(`${model.provider}/${model.id}`, { max: 90 })} tool=${sanitizeNarrationText(call.name, { max: 80 })} argKeys=${sanitizeNarrationText(argKeys, { max: 160 })}`));
      }
      let result;
      let ok = true;
      let realTxAttempt = null;
      let policyRefusal = false;
      let hookPre = { blocked: false, reason: '', notes: [] };
      let defaultTestCommand = null;
      const permission = evaluatePermission({
        mode: activePermissionMode,
        allow: activeAllow,
        deny: activeDeny,
        toolRules,
        name: call.name,
        args: call.args,
        isTTY,
      });
      // Snapshot the pre-image before the call can touch disk. A denied
      // permission decision never reaches this point.
      if (permission.decision !== 'deny' && !isReadOnlyTool(call.name, call.args) && agent.rewind?.snapshot) {
        await agent.rewind.snapshot(call, messages.slice(0, turnStart + 1), turnStart, turnLabel);
      }
      if (agent.stream?.toolUse) agent.stream.toolUse(call);
      // Bench write-before-check gate: a live row must write its deliverable
      // before running a check or tests. Other sessions are unchanged.
      const benchWriteGate = process.env.TERMUX_CODE_BENCH_WRITE_FIRST === '1' && root && !progress.recon &&
        (call.name === 'bash' || call.name === 'run_tests')
        ? writeBeforeCheckToolGate({
          tool: call.name, args: call.args, root,
          prompt: String(originalRequest || ''), changedFiles: [...changed],
        })
        : { blocked: false, message: '' };
      // Silent-build artifact evidence (444): snapshot artifact dirs
      // before a bash/run_tests build so the post-call check can tell
      // a silent-but-real build from one that changed nothing. The
      // check definition rides along for silent-known `npm run check`.
      const callCommand = String(call.args?.command ?? '').trim();
      const callScriptName = /^npm run (\w+)$/.exec(callCommand)?.[1]
        || (callCommand === 'npm test' ? 'test' : null);
      const checkEvidenceOpts = {
        artifactChanged: false,
        checkScript: callScriptName ? agent.verify?.definition?.scripts?.[callScriptName] : undefined,
      };
      // Silent assert script (audit 451): a plain `node x.test.js`
      // full of bare asserts prints nothing on success. Read the test
      // file (bounded) BEFORE it runs so exit 0 + assertion count can
      // count as passed evidence; zero assertions stays unverified.
      if (root && permission.decision !== 'deny' && (call.name === 'bash' || call.name === 'run_tests') && callCommand) {
        const body = await readPlainTestFileBody(root, callCommand).catch(() => null);
        if (body != null) checkEvidenceOpts.testFileBody = body;
      }
      const artifactsBeforeCall = root && permission.decision !== 'deny'
        && (call.name === 'bash' || call.name === 'run_tests')
        && /^(?:npm run build|make build)$/.test(callCommand)
        ? await snapshotArtifacts(root).catch(() => null) : null;
      try {
        if ((agent.allowedTools && !toolAllowed({ name: agent.agentName || 'this run', tools: agent.allowedTools }, call.name)) ||
            (Array.isArray(agent.disallowedTools) && agent.disallowedTools.includes(call.name))) {
          // The allowlist is enforced here, before hooks, approvals or the
          // dispatcher: a named sub-agent or an --allowed-tools run cannot
          // reach a tool it was not given. disallowedTools from agent
          // front matter is enforced on the same path.
          result = deniedToolMessage({ name: agent.agentName || 'this run', tools: agent.allowedTools, disallowedTools: agent.disallowedTools }, call.name);
          ok = false;
          policyRefusal = true;
        } else if (agent.qualityGates && (call.name === 'write_file' || call.name === 'append_file') && String(call.args?.content ?? '').length > MAX_SINGLE_WRITE_CHARS) {
          // Refuse before disk so a truncated reply can never leave a half
          // file behind. The model gets the write+append chunk instruction.
          result = largeWriteRefusal(String(call.args?.content ?? '').length, { chunkChars: adaptiveState.chunk });
          ok = false;
          policyRefusal = true;
        } else if (heldResults.has(call)) {
          // Invalid arguments: the model gets the validation error and the
          // exact minimal call to send back. Nothing touched the workspace.
          result = heldResults.get(call);
          ok = false;
        } else if (call.args && typeof call.args._error === 'string') {
          // The gateway refused oversized arguments; say why, don't run.
          result = call.args._error;
          ok = false;
        } else if (excludedPathReason(agent.projectConfig, call)) {
          result = excludedPathReason(agent.projectConfig, call);
          ok = false;
          policyRefusal = true;
        } else if (commandBlockReason(agent.projectConfig, call)) {
          result = commandBlockReason(agent.projectConfig, call);
          ok = false;
          policyRefusal = true;
        } else if (benchWriteGate.blocked) {
          result = benchWriteGate.message;
          ok = false;
        } else if (
          (hookPre = await runPreHooks(hooks, { root, tool: call.name, args: call.args, sessionId: agent.sessionId, policy: agent.timeouts, promptRunner: hookPromptRunner, onWarning: hookWarn, onStatus: hookWarn })).blocked
        ) {
          // PreToolUse gates every outbound action, not just local tools:
          // MCP and Composio calls used to run before this check, so a hook
          // that blocks a tool never saw them. The hook runs once per call,
          // before any branch that acts.
          result = `Blocked by a project hook: ${hookPre.reason}`;
          ok = false;
          policyRefusal = true;
        } else if (permission.decision === 'deny') {
          // A denied call returns a tool error, not a crash and not a silent
          // skip: the model is told this was a permission decision.
          result = permission.reason;
          ok = false;
          policyRefusal = true;
        } else if (prefetched?.has(call)) {
          // Consumed only after every gate above passed, matching the
          // prefetch selection: a gated call never ran ahead of its gate.
          result = prefetched.get(call);
        } else if (isGatewayTool(call.name)) {
          // Composio tools run server-side through the gateway, where the
          // Composio key lives — never on the phone, which holds no key.
          // A remote app action gets the same yes/no approval as a local
          // write or shell command, because its side effects live outside
          // the phone.
          // Permission mode already approved this call (or bypassed the
          // prompt); do not ask a second time here.
          {
            beginToolNarration();
            try {
              result = await executeGatewayTool({
                gateway: gateway.gateway,
                gatewayToken: gateway.gatewayToken,
                name: call.name,
                args: call.args,
              });
            } finally {
              narration.stop();
            }
          }
        } else if (parseQualified(call.name)) {
          // A remote MCP tool: approved like any other outbound action, then
          // run through lib/mcp.mjs against the server that owns the name.
          // The servers come through the agent context: turn() is module-level,
          // so it cannot see main()'s local list (it used to throw
          // "mcpServers is not defined" on every MCP call).
          {
            beginToolNarration();
            try {
              result = await (agent.mcpRunner || runMcpTool)(agent.mcpServers || [], call.name, call.args, async () => true);
              try { agent.mcpLoaded?.add?.(call.name); } catch { /* optional deferred-schema set */ }
            } finally {
              narration.stop();
            }
          }
        } else {
          beginToolNarration();
          // Snapshot the same default the runner is about to select. Match
          // evidence by command, not whether the model named it explicitly.
          if (root && !progress.recon && call.name === 'run_tests' && call.args.command === undefined) {
            defaultTestCommand = await detectVerifyCommand(root, [...changed]);
            if (defaultTestCommand) {
              narration.setDetail(`check: ${sanitizeNarrationText(defaultTestCommand, { max: 100 })}`);
            }
          }
          {
            try {
              const rawCmd = call.name === 'run_tests'
                ? (call.args.command === undefined ? (defaultTestCommand || '') : String(call.args.command ?? ''))
                : String(call.args?.command ?? '');
              if ((call.name === 'bash' || call.name === 'run_tests') && isRealTxCommand(rawCmd)) {
                const details = await describeRealTxCommand(rawCmd, { root });
                const beforeLine = realTxBeforeLine(details, rawCmd);
                realTxAttempt = { command: rawCmd, beforeLine };
                persistRealTxState({ beforeLine });
                console.log(C.amber(`  [real-tx] ${beforeLine}`));
              }
              result = await (agent.toolRunner || runTool)(call.name, call.args, {
            root,
            userPrompt: originalRequest,
            isSubagent: agent.isSubagent === true,
            promptContext: stagedPromptContext || null,
            chunkChars: adaptiveState.chunk,
            onSectionRead: (id) => { promptPathGuard.readSections.add(id); void queuePhaseFlush(); },
            // A save-destined task keeps more of each fetched page so the
            // model can cite and save real content instead of an excerpt.
            saveFetchChars: Boolean(progress.outputFile),
            changedFiles: [...changed],
            // compare_quotes binds source+figures to pages actually
            // fetched this turn; model-supplied source/time alone
            // never ranks as verified.
            fetchedEvidence: evidenceLedger.entries
              .filter((e) => e.kind === 'fetch' && /^https:\/\//i.test(String(e.source || '')))
              .map((e) => ({ url: e.source, text: e.evidenceText || '', at: e.at ? new Date(e.at).toISOString() : null })),
            // The read_resource and search_tools tools resolve against the same live
            // list the namespaced MCP tools use; search_tools also marks schemas loaded.
            mcpServers: agent.mcpServers || [],
            mcpLoaded: agent.mcpLoaded || null,
            webBudget: runWebBudget,
            // Real CLI sessions load a config (defaults require reads); direct
            // turn() callers with no config keep the old tool behavior.
            requireReads: agent.projectConfig ? agent.projectConfig.require_reads !== false : false,
            guardPath: (p) => guardPathFor(call, p),
            specLayout: specLayoutHint,
            specFeatures,
            specTargetLines,
            specAttempt: specPhase.active ? specPhase.failures + 1 : null,
            specMaxAttempts: SPEC_MAX_ATTEMPTS,
            // Write gate: planned line floor, explicit small-file allowance,
            // and chunk allowance for big-file writes.
            writeGate: {
              minLinesFor: (rel) => {
                const mod = bigPlan?.modules?.find((m) => m.path === rel || m.test === rel);
                return mod && mod.path === rel ? (Number(mod.minLines) || 0) : 0;
              },
              allowSmallFor: (rel) => Array.isArray(agent.allowSmallFiles) && agent.allowSmallFiles.includes(rel),
              allowPartialFor: (rel, content) => String(content ?? '').length >= 900,
            },
            // The permission gate above has already approved this call.
            approve: async () => true,
            todoWrite: (todoArgs) => {
              // The durable build plan is the task checklist; a model's short
              // todo list must not replace it and drop the 79-module count.
              if (buildStateDrivesPlan) {
                const doneNow = planSteps.filter((s) => s.done).length;
                return `[Build state] Durable plan is authoritative: ${doneNow}/${planSteps.length} done. ` +
                  `Next unfinished module: ${activeBuildState.next || 'verify'}. Do not replace the plan with a shorter todo list.`;
              }
              const parsed = validateTodos(todoArgs?.items);
              if (!parsed.ok) {
                if (Array.isArray(todoArgs?.items) && todoArgs.items.length > PLAN_STEPS_MAX) {
                  metrics.planTruncated = { kept: PLAN_STEPS_MAX, total: todoArgs.items.length };
                }
                return todoWriteError(parsed.error);
              }
              // Live 2026-12-10: a model re-sent the unchanged list twice
              // believing that completes the work (it even annotated the
              // call "All tasks completed successfully"), then died with
              // the todos still open. The board alone does not say so:
              // name the no-change explicitly and how completion works.
              todoTouchedThisTurn = true;
              if (todoItems.length && JSON.stringify(parsed.items) === JSON.stringify(todoItems)) {
                return `${renderTodos(todoItems)}\nNo change: this list is identical to the current one, so nothing was marked done. To complete a step, send the full list again with that item's status set to "completed".`;
              }
              todoItems = parsed.items;
              todoTouchedThisTurn = true;
              agent._turnTodos = todoItems;
              planSteps = todosToPlan(todoItems);
              metrics.summaryPlan = planRecord(planSteps);
              delete metrics.planTruncated;
              if (typeof agent.onTodos === 'function') agent.onTodos(todoItems);
              return renderTodos(todoItems);
            },
            // The task tool: a sub-agent with a fresh context (set up in
            // main() and handed in through the agent context — turn() cannot
            // see that local binding itself).
            spawn: agent.spawn,
            spawnBatch: agent.spawnBatch,
            readSkill: async (name) => {
              const r = await readSkillByName(root, name, { home: HOME_DIR });
              return r.ok ? `Skill: ${r.name}\nDescription: ${r.description}\n\n${r.text}` : r.error;
            },
            // Only the browser tool reads these: its no-Chromium read
            // fallback goes through the gateway, like Composio does.
            gateway: gateway.gateway,
            gatewayToken: gateway.gatewayToken,
            // A resolver, not a snapshot: a scanner the tool starts mid-turn
            // brings its own URL and access code to the very next call.
            recon: typeof agent.reconSettings === 'function' ? agent.reconSettings : agent.recon,
            reconActive: typeof agent.isReconActive === 'function' ? agent.isReconActive() : false,
            // Same memo as the pre-flight: the model's own health call after
            // it does not hit the backend a second time per turn.
            reconState: agent.reconState,
            startBackend: agent.startBackend,
            // The CLI's own commands: the model runs them instead of asking
            // the owner to type /context, /compact, /export and friends.
            session: agent.session,
            // Ctrl-C reaches the child process group through this signal, and
            // the deadline policy decides the shell timeout.
            timeouts: agent.timeouts,
            secretsEnv: secretsEnvResolver,
            secretsList: secretsListResolver,
            secretsSet: secretsSetResolver,
            signal: agent.abortSignal,
            onSlow: ({ elapsedMs, backgroundAfterMs }) => {
              if (narration.isEnabled()) {
                const long = backgroundAfterMs > 0 && elapsedMs >= backgroundAfterMs
                  ? ' · long job: use the process tool to keep it running in the background' : '';
                narration.setDetail(`still running · ${formatElapsed(elapsedMs)}${long}`);
              } else {
                agent.onSlow?.({ elapsedMs, backgroundAfterMs });
              }
            },
              });
            } finally {
              narration.stop();
            }
          }
          const hookNotes = hookPre.notes.length ? '\n' + hookPre.notes.join('\n') : '';
          const hookPost = await runPostHooksResult(hooks, { root, tool: call.name, args: call.args, result, sessionId: agent.sessionId, policy: agent.timeouts, promptRunner: hookPromptRunner, onWarning: hookWarn, onStatus: hookWarn });
          result = hookPost.result + hookNotes;
        }
        // PostToolUse runs after remote calls too, with the same notes the
        // local branch appends — a hook watching an MCP or Composio result
        // used to never fire. (A call the pre-hook blocked never ran, so no
        // post-hook fires for it.)
        if (!hookPre.blocked && (isGatewayTool(call.name) || parseQualified(call.name))) {
          const hookNotes = hookPre.notes.length ? '\n' + hookPre.notes.join('\n') : '';
          const hookPost = await runPostHooksResult(hooks, { root, tool: call.name, args: call.args, result, sessionId: agent.sessionId, policy: agent.timeouts, promptRunner: hookPromptRunner, onWarning: hookWarn, onStatus: hookWarn });
          result = hookPost.result + hookNotes;
        }
        if (!hookPre.blocked && !ok) {
          await runEventHooks(hooks, 'PostToolUseFailure', {
            root, sessionId: agent.sessionId,
            payload: eventPayload({
              event: 'PostToolUseFailure', sessionId: agent.sessionId, cwd: root,
              error: String(result ?? '').slice(0, 4000),
              extra: { tool_name: call.name, tool_input: call.args ?? null, tool_response: String(result ?? '').slice(0, 4000) },
            }),
            promptRunner: hookPromptRunner, onWarning: hookWarn,
          });
        }
        // Redact known vault values from every tool result before model context.
        if (activeVault?.unlocked) result = activeVault.redact(result);
      } catch (err) {
        // One plain line, never a stack: what failed, which path or command,
        // the likely cause, and the next step. --debug adds the stack.
        result = 'Error: ' + explainError(err, {
          path: call.args?.path,
          command: call.args?.command,
          target: call.args?.url || call.args?.from || call.args?.target,
        }) + (agent.debugTools && err?.stack ? `\n${err.stack}` : '');
        ok = false;
      }
      // D9-lite: append one audit line for every state-changing call. This is
      // logging only: it never changes the result, never asks, never blocks.
      try {
        if (activeAuditTrail && root && !hookPre.blocked) {
          const exitMatch = /^exit (\d+)\r?(?:\n|$)/.exec(String(result ?? ''));
          activeAuditTrail.record({
            tool: call.name,
            args: call.args,
            cwd: root,
            ok,
            exitStatus: exitMatch ? Number(exitMatch[1]) : (ok ? 0 : 1),
          });
        }
      } catch { /* audit must never stop the run */ }
      narration.stop();
      if (root && checkEvidenceOpts.testFileBody === undefined && (call.name === 'bash' || call.name === 'run_tests') && defaultTestCommand) {
        const body = await readPlainTestFileBody(root, defaultTestCommand).catch(() => null);
        if (body != null) checkEvidenceOpts.testFileBody = body;
      }
      if (artifactsBeforeCall) {
        checkEvidenceOpts.artifactChanged = artifactsChanged(
          artifactsBeforeCall,
          await snapshotArtifacts(root).catch(() => artifactsBeforeCall),
        );
      }
      const promptReadNote = promptReadNotes.get(call);
      if (promptReadNote) result = `${String(result ?? '')}\n${promptReadNote}`;
      const shownResult = activeVault?.unlocked ? activeVault.redact(result) : String(result ?? '');
      // Real transaction test: print the after line (hash or real error) and
      // record the separate state. A simulation pass never marks this done.
      {
        const exitMatchTx = /^exit (\d+)/.exec(shownResult);
        const txExitFailed = exitMatchTx ? Number(exitMatchTx[1]) !== 0 :
          (/^Command (?:timed out|interrupted|not started|stopped|terminated)/i.test(shownResult) || ok === false);
        if (realTxAttempt) {
          const outcome = classifyRealTxResult({ command: realTxAttempt.command, result: shownResult, ok: ok !== false });
          const afterLine = outcome.afterLine;
          console.log(outcome.state === 'failed' ? C.red(`  [real-tx] ${afterLine}`) : C.green(`  [real-tx] ${afterLine}`));
          persistRealTxState({ realTx: outcome.state, txHash: outcome.txHash, error: outcome.error, afterLine });
          if (outcome.state === 'failed') workStatus.failed(`real transaction test failed: ${outcome.error || 'unknown error'}`);
          else workStatus.progress(`real transaction ${outcome.state}: ${outcome.txHash}`);
        } else if (realTxRequired && (call.name === 'bash' || call.name === 'run_tests')) {
          const cmdText = String(call.args?.command ?? defaultTestCommand ?? '');
          const looksSim = isSimulationCommand(cmdText) || /\bSIMULATION\b/.test(shownResult);
          if (looksSim && !isRealTxCommand(cmdText)) {
            if (txExitFailed) {
              persistRealTxState({ simulation: 'failed', simulationError: extractRealError(shownResult) || 'the simulation command failed' });
            } else {
              const wasVerified = currentRealTxState().simulation === 'verified';
              persistRealTxState({ simulation: 'verified', simulationError: null });
              if (!wasVerified) {
                const rtx = currentRealTxState();
                if (realTxFinishIssue(rtx)) {
                  console.log(C.dim(`  [progress] Simulation test passed (simulation verified). Next: ${realTxNextLine(rtx)}`));
                }
              }
            }
          } else if (!looksSim) {
            const txHash = extractTxHash(shownResult);
            if (txHash && /\b(?:tx|transaction|transfer|send|broadcast|receipt|wallet)\b/i.test(cmdText)) {
              const outcome = classifyRealTxResult({ command: cmdText, result: shownResult, ok: ok !== false });
              console.log(outcome.state === 'failed' ? C.red(`  [real-tx] ${outcome.afterLine}`) : C.green(`  [real-tx] ${outcome.afterLine}`));
              persistRealTxState({ realTx: outcome.state, txHash: outcome.txHash, error: outcome.error, afterLine: outcome.afterLine });
            }
          }
        }
      }
      {
        const exitMatch = /^exit (\d+)/.exec(shownResult);
        const firstLine = sanitizeNarrationText(shownResult.split('\n').find((l) => l.trim()) || '', { max: 90 });
        if (!ok || (exitMatch && exitMatch[1] !== '0')) {
          workStatus.failed(`${toolNarration} failed${exitMatch ? ` (exit ${exitMatch[1]})` : ''}${firstLine && !/^exit \d+$/.test(firstLine) ? `: ${firstLine}` : ''}`);
        } else if (exitMatch) {
          workStatus.progress(`${toolNarration} finished, exit 0${firstLine && !/^exit \d+$/.test(firstLine) ? `: ${firstLine}` : ''}`);
        } else {
          workStatus.progress(`${toolNarration} done${firstLine ? `: ${firstLine}` : ''}`);
        }
      }
      if (agent.debugTools) {
        const first = sanitizeNarrationText(shownResult.split('\n')[0], { max: 160 });
        if (!cleanScreen) console.log(C.grey(`  [tools] ${sanitizeNarrationText(call.name, { max: 80 })} → ${ok ? 'ok' : 'failed'} · ${String(result ?? '').length} chars · ${first}`));
      }
      metrics.toolResults++;
      turnTools.push({ name: call.name, calls: 1, durationMs: Date.now() - toolStarted });
      let projectCheck = null;
      let sideVerifyNote = '';
      if (ok && !hookPre.blocked && root && !progress.recon &&
          /^exit \d+\r?(?:\n|$)/.test(String(result ?? ''))) {
        const given = typeof call.args.command === 'string' ? call.args.command.trim() : '';
        const configured = agent.verify?.command?.trim();
        // Any recognized local check counts, whichever tool ran it:
        // bash `python st.py`, `python -m unittest`, a loopback curl
        // probe. Restricting bash to the configured/default command
        // (or node --test) meant a passing script check was invisible
        // to verification (live 2026-12-16/17 paygate).
        const command = call.name === 'run_tests'
          ? (call.args.command === undefined ? defaultTestCommand : given)
          : call.name === 'bash' ? given : '';
        // Side verify script on a research task: model-written
        // scaffolding asserting its own hardcoded data. It never
        // counts as verification, however green it prints — research
        // accuracy is judged by the research gate against fetched
        // sources. Any script file created this turn and run directly
        // on a research task is scaffolding, named verify or not.
        const scriptMatch = /^(?:node(?: --check| --test)?|python3?|sh|bash) (?:\.\/)?([\w./-]+\.(?:mjs|cjs|js|py|sh))\b/.exec(command);
        const sideScript = scriptMatch && changed.has(scriptMatch[1])
          && !/\.(?:test|spec)\./.test(scriptMatch[1])
          && !originalRequest.includes(scriptMatch[1])
          && (researchTaskNow() || sideVerifyScriptInCommand(command) || configured || defaultTestCommand)
          ? scriptMatch[1] : null;
        if (sideScript) {
          sideVerifyNote = `\n[Research gate] Running ${sideScript} does not verify the research: a side script asserting hardcoded data proves nothing about accuracy. The research gate judges ${progress.outputFile} against the fetched sources at finish; cite fetched URLs verbatim and make every date/codename match a fetched source.`;
        }
        const nodeTestSource = !sideScript && /^node --test\b/.test(command)
          ? await readNodeTestSource(root, command).catch(() => undefined)
          : undefined;
        const checkOptsHere = nodeTestSource !== undefined
          ? { ...checkEvidenceOpts, testSource: nodeTestSource } : checkEvidenceOpts;
        const full = sideScript ? null : observedCheckStatus(command, result, checkOptsHere);
        if (full === 'passed' && checkEvidenceOpts.testFileBody !== undefined) {
          const ev = plainNodeTestEvidence(command, result, checkEvidenceOpts);
          if (ev.status === 'passed' && ev.assertCount >= 1 && !cleanScreen) {
            console.log(C.dim(`  [check] ${command} passed: ${ev.evidence}.`));
          }
        }
        const focused = !sideScript && !full && (call.name === 'run_tests' || call.name === 'bash') && !agent.isReconActive?.() &&
          supportsLocalPlanning(recoveredCoding?.prompt ?? originalRequest)
          ? focusedNodeCheckStatus(command, result, checkOptsHere)
          : null;
        // A focused check on the workspace's only test file IS the
        // whole-project check (live 2026-12-16: from-scratch build ran
        // its sole test file three times passing, ended unverified;
        // cb-debug repair ran sole inventory.test.mjs via bash, 4/4,
        // ended false incomplete). Sole file means no rest to verify,
        // whoever wrote it, whichever tool ran it.
        const focusedTarget = /^node --test (?:\.\/)?(\S+)$/.exec(command)?.[1];
        // Only when the project check itself is node --test: with
        // verification disabled or a broader configured check, a
        // focused pass stays focused (pinned cli-turn contract).
        const checkIsNodeTest = agent.verify?.enabled &&
          (!configured && !defaultTestCommand || /^node --test\b/.test(configured || defaultTestCommand || ''));
        const wholeProject = focused && focusedTarget && checkIsNodeTest
          ? await focusedIsWholeProject(root, command)
          : false;
        // Time limits and signal exits are not failing tests to repair.
        // Pending (must pass before finish) only for an explicit
        // run_tests, the configured/default check, a node --test, or a
        // plain local script/probe check. A generic bash `npm test`
        // stays observed evidence only (pinned contract).
        const pendingEligible = call.name === 'run_tests' || command === configured ||
          command === defaultTestCommand || /^node --test\b/.test(command || '') ||
          Boolean(localCheckStatus(command, result));
        if ((full || focused) && exitCodeOf(result) < 124) projectCheck = { command, status: full || focused, focused: Boolean(focused) && !wholeProject, pendingEligible };
        if (projectCheck) {
          recordSummaryCheck(metrics.summaryChecks, projectCheck.command, projectCheck.status);
          narration.note(checkResultText(projectCheck.command, projectCheck.status === 'passed'));
          if (projectCheck.status === 'passed') { workStatus.progress(`check passed: ${projectCheck.command}`); planCap.noteProgress(); }
          else if (projectCheck.status === 'failed') workStatus.failed(`check failed: ${projectCheck.command}`);
        }
        else if (call.name === 'bash' && !sideVerifyNote) { const seen = observedCheckStatus(call.args.command, result, checkEvidenceOpts); if (seen) recordSummaryCheck(metrics.summaryChecks, String(call.args.command ?? '').trim(), seen); }
        else if (call.name === 'run_tests' && !sideVerifyNote) { const code = exitCodeOf(result); if (code < 124) recordSummaryCheck(metrics.summaryChecks, command || 'run_tests', code === 0 ? 'unrecognized' : 'failed'); }
      }
      if (root && !progress.recon && !hookPre.blocked && !sideVerifyNote && (call.name === 'run_tests' || projectCheck)) {
        const given = typeof call.args.command === 'string' ? call.args.command.trim() : null;
        const key = call.name === 'run_tests' ? given ?? defaultTestCommand : projectCheck?.command;
        const output = String(result ?? '');
        const passedHere = /^exit 0\r?(?:\n|$)/.test(output) &&
          (observedCheckStatus(key || given || '', output, checkEvidenceOpts) === 'passed' || focusedNodeCheckStatus(key || given || '', output) === 'passed' || projectCheck?.status === 'passed')
          && !isVacuousCheckOutput(output);
        if (passedHere) {
          incompleteLocalChecks.delete(key);
          if (call.name === 'run_tests' && call.args.command === undefined) incompleteLocalChecks.delete(null);
          // A passing recognized check also resolves a no-command
          // entry: that entry meant "no check ran", not "this
          // specific check failed". An explicitly failing or timed-out
          // check is only cleared by its own fresh pass (pinned
          // contract: an unrelated passing check does not resolve it).
          if (projectCheck?.status === 'passed' || call.name === 'run_tests') {
            incompleteLocalChecks.delete(null);
          }
        } else if (call.name === 'run_tests' && !projectCheck) {
          if (/^exit [1-9]\d*\r?(?:\n|$)/.test(output)) incompleteLocalChecks.set(key, 'failed');
          else if (/^Command (?:not started|stopped:|terminated by |timed out )/.test(output)) {
            incompleteLocalChecks.set(key, 'runner_error');
          }
          // "No test command found" is not recorded: nothing ran and
          // nothing failed. Recording it made the finish end blocked
          // even after a later bash check passed (live 2026-12-17).
        }
      }
      // A real assertion or syntax error can contain "Error:"; that is not
      // a permission denial. Retain the full output in the tool transcript.
      observeTaskTool(progress, call.name, call.args, projectCheck ? 'exit ' + exitCodeOf(result) : shownResult);
      // Anti-hallucination ledger: every tool result is evidence;
      // final claims must map to it (lib/grounding.mjs).
      // Authored-path taint: reading/grepping a file the model just
      // wrote this turn is not evidence for its claims (write ->
      // read -> claim self-certified invented prices/URLs).
      const authoredPath = [...changed].some((f) => f && !f.startsWith('(') &&
        (String(call.args?.path || '') === f || String(call.args?.path || '').endsWith('/' + f) ||
         (call.name === 'bash' && /\b(?:cat|grep|head|tail|sed|awk)\b/.test(String(call.args?.command || '')) &&
          String(call.args?.command || '').includes(f))));
      // Bash that writes (redirect/heredoc/tee/cp/mv/sed -i) is
      // authored content, not evidence, wherever it lands.
      const bashWrites = call.name === 'bash' && /(?:^|[\s;&|])(?:tee|cp|mv|install|dd)\b|>>?\s*\S|<<<?\s*['"]?\w+|\bsed\s+-i\b|\bperl\s+-i\b/.test(String(call.args?.command || ''));
      const authoredText = [
        call.args?.content, call.args?.new_text, call.args?.newText, call.args?.new_string, call.args?.patch,
        ...(Array.isArray(call.args?.edits) ? call.args.edits.map((e) => e?.new_text || e?.newText || e?.new_string || '') : []),
        call.name === 'bash' || call.name === 'run_tests' ? call.args?.command : '',
        ['todo_write','task','web_search','search','fetch_url','remember','json_query','http_request','money','cc_crypto','wallet'].includes(call.name) ? JSON.stringify(call.args ?? {}) : '',
      ].filter((x) => typeof x === 'string' && x).join('\n');
      if (ok && !isToolErrorResult(result) && !((call.name === 'bash' || call.name === 'run_tests') && exitCodeOf(result) !== 0)) evidenceLedger.add({
        // Money figures derived from model args (or paper/unverified
        // records) are authored, never credible evidence; only
        // harness-fetched money actions stay credible.
        kind: authoredPath || bashWrites
          || (call.name === 'money' && ['compare_quotes','buy_calc','cc_plan','preview_tx','receipt_record','receipts_list','wealth_report','exchange_demo'].includes(call.args?.action))
          ? 'write' : call.name === 'fetch_url' ? 'fetch' : call.name,
        source: call.name === 'fetch_url' ? finalUrlFromFetchResult(result, call.args?.url)
          : String(call.args?.path || call.args?.command || call.args?.url || call.args?.query || call.name),
        text: call.name === 'web_search' ? String(result ?? '').split('\n').filter((l) => !/Query phrasings run|lead only/i.test(l)).join('\n') : String(result ?? ''),
        authoredText,
      });
      if (ok && call.name === 'money' && call.args?.action === 'check_address') {
        const m = /^(0x[0-9a-fA-F]{40}) \([^)]*\) chainId (\d+) block (\d+): balance ([0-9.]+).*?Source (\S+) @ (\S+?)(?:\. Explorer: (\S+))? /.exec(String(result ?? ''));
        // Ownership binding: a rich whale/exchange address the model
        // picked is a real balance but invented attribution. Real
        // wealth only when the owner named that address in the ask
        // (never a subagent prompt) and asset is chain-specific.
        const chainAsset = { 1: 'ETH', 137: 'POL', 56: 'BNB', 42161: 'ETH', 8453: 'ETH', 10: 'ETH' }[Number(m?.[2])];
        const askLow = String(originalRequest || '').toLowerCase();
        const negatedAddr = m && (new RegExp(`(?:not mine|not my|recipient|example|whale|inspect|someone else)[^.]{0,60}${m[1].toLowerCase()}`).test(askLow)
          || new RegExp(`${m[1].toLowerCase()}[^.]{0,60}(?:not mine|not my|recipient|example|whale|someone else)`).test(askLow));
        const ownAddr = m && (new RegExp(`(?:my|own)\\s+(?:wallet|address)[^.]{0,80}${m[1].toLowerCase()}`).test(askLow)
          || new RegExp(`${m[1].toLowerCase()}[^.]{0,40}(?:is\\s+)?(?:my|mine|own wallet)`).test(askLow));
        if (m && chainAsset && !agent.isSubagent && !negatedAddr && ownAddr
          && askLow.includes(m[1].toLowerCase())) {
          metrics.wealthEvidence = [...(metrics.wealthEvidence || [])
            .filter((e) => String(e.address || '').toLowerCase() !== m[1].toLowerCase()), {
            kind: 'wallet-balance', address: m[1], amount: m[4], asset: chainAsset,
            block: Number(m[3]), checkedAt: m[6], evidenceUrl: m[7] || m[5], source: m[5], harnessVerified: true,
          }];
        }
      }
      if (ok && call.name === 'money' && call.args?.action === 'cc_run' && !agent.isSubagent) {
        // Harness tool result only: wealthEvidence minted by
        // runCcScript from a signed checkpoint (verified receipt or
        // labelled partial). Re-validate chain binding before it
        // counts as Real; model text can never inject this line
        // because it is parsed from the tool result, not the reply.
        const wm = /^wealthEvidence: (\[.*\])$/m.exec(String(result ?? ''));
        if (wm) {
          try {
            const { validateRealEvidence } = await import('../lib/evidence.mjs');
            const entries = JSON.parse(wm[1]).filter((e) => e?.harnessVerified === true && validateRealEvidence(e).ok);
            if (entries.length) {
              const seen = new Set((metrics.wealthEvidence || []).map((e) => String(e.txHash || '').toLowerCase()));
              metrics.wealthEvidence = [...(metrics.wealthEvidence || []),
                ...entries.filter((e) => !seen.has(String(e.txHash || '').toLowerCase()))];
            }
          } catch { /* malformed harness line counts as no evidence */ }
        }
      }
      if (ok && call.name === 'money' && call.args?.action === 'wealth_report') {
        // model realEvidence args never become wealth evidence
        if (Array.isArray(call.args.paperEvidence)) metrics.paperEvidence = [...(metrics.paperEvidence || []), ...call.args.paperEvidence];
      }
      // Multi-stage flow evidence: what this call proved. Advancing is
      // best-effort and silent; the finish path enforces the stages.
      if (ok) {
        // Research evidence counts success, not the call: a failed
        // search (verification page, 429) recorded as 'searched' let
        // a guessed integration conclude as researched.
        if (call.name === 'web_search' && isSearchSuccess(result)) {
          recordStageEvidence(flow, { kind: 'searched', value: String(call.args?.query ?? '') });
          // web_search reads the top pages in full: record each page it
          // read as fetched evidence so citations, dates and "show the
          // excerpt" checks work from the page text itself, not snippets.
          const status = searchStatus();
          for (const page of status?.fetched ?? []) {
            if (page?.url && page?.text) {
              recordStageEvidence(flow, { kind: 'fetched', value: {
                url: page.url, text: page.text,
                sourceDate: page.sourceDate || '', fetchedAt: page.fetchedAt || '',
              } });
            }
          }
        }
        else if (call.name === 'web_search' && isSearchUnavailable(result)) {
          // Recorded for the citation gate (honest gap, no invented
          // citations) and the full report (backends tried).
          const status = searchStatus();
          recordStageEvidence(flow, { kind: 'search-unavailable', value: { query: String(call.args?.query ?? ''), tried: status?.tried ?? [] } });
          metrics.searchGap = { query: String(call.args?.query ?? ''), tried: status?.tried ?? [] };
        }
        else if (call.name === 'fetch_url' &&
            /^HTTP 2\d{2} https?:\/\/[^\r\n]+\r?\n\s*\S/.test(String(result ?? '')) &&
            !String(result ?? '').split('\n', 1)[0].includes(' returned no readable text:') &&
            !String(result ?? '').split('\n', 1)[0].includes(' returned a paywall')) {
          // Evidence is the canonical final URL the fetch landed on
          // (post-redirect, from the result header), not the requested
          // URL: a redirecting source must be citable as read. Keep the
          // source date and fetch time from the header for dated citations.
          recordStageEvidence(flow, { kind: 'fetched', value: {
            url: finalUrlFromFetchResult(result, call.args?.url),
            text: String(result ?? '').split('\n').slice(1).join('\n'),
            sourceDate: sourceDateFromFetchResult(result),
            fetchedAt: fetchedAtFromFetchResult(result),
          } });
        }
        else if (['read_file', 'read_files', 'read_range', 'grep', 'glob', 'outline', 'project_map', 'list_dir', 'recon_anything'].includes(call.name)) recordStageEvidence(flow, { kind: 'inspected', value: String(call.args?.path || call.args?.pattern || call.args?.query || call.args?.url || call.name) });
        else if (['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) recordStageEvidence(flow, { kind: 'changed', value: String(call.args?.path || '') });
        else if (call.name === 'bash' && /\b(?:ls|cat|find|grep|rg|git status)\b/.test(String(call.args?.command ?? ''))) recordStageEvidence(flow, { kind: 'inspected', value: String(call.args.command) });
      }
      // D10 evidence trail: store queries, fetched/skipped URLs and reasons
      // with the run, including a cache-hit marker from the read cache.
      if (root && (call.name === 'web_search' || call.name === 'fetch_url')) {
        const cached = /\[cached: unchanged/.test(String(result ?? ''));
        if (call.name === 'web_search') {
          await recordWebSearchEvidence({
            root, runId: agent.runId || null,
            query: String(call.args?.query ?? ''), result: String(result ?? ''),
            status: searchStatus(), cached,
          }).catch(() => {});
        } else {
          await recordWebFetchEvidence({
            root, runId: agent.runId || null,
            url: String(call.args?.url ?? ''), result: String(result ?? ''), cached,
          }).catch(() => {});
        }
      }
      if (projectCheck) recordStageEvidence(flow, { kind: 'checked', value: { command: projectCheck.command, status: projectCheck.status === 'passed' ? 'passed' : 'failed' } });
      let stepped;
      do { stepped = advanceStage(flow); } while (stepped.advanced);
      // Deliverable read-back: a "Wrote" message is not proof the file
      // landed whole. Read it back; on failure, unmark the output so the
      // artifact gate keeps demanding it, and tell the model why.
      if (ok && progress.outputFile && ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name) && root) {
        const writtenPaths = pathsFromCall(call);
        const hitsOutput = writtenPaths.some((p) => {
          const base = String(p).split('/').pop();
          return p === progress.outputFile || base === progress.outputFile || String(p).endsWith('/' + progress.outputFile);
        });
        if (hitsOutput) {
          const targetPath = writtenPaths.find((p) => String(p).split('/').pop() === String(progress.outputFile).split('/').pop()) || writtenPaths[0];
          const back = await verifyWrittenFile(path.join(root, targetPath), { expectMinChars: 10 }).catch(() => ({ ok: false, chars: 0, error: 'could not read back' }));
          if (!back.ok) {
            progress.outputWritten = false;
            result = String(result ?? '') + `\n[read-back] ${back.error}`;
            if (!cleanScreen) console.log(C.amber(`  [artifact] Read-back failed for ${progress.outputFile}: ${back.error}`));
          }
        }
      }
      if (wroteFiles(call.name, result) || call.name === 'bash' || call.name === 'run_tests') {
        // A later edit invalidates a passing check, so a write clears it.
        // But a plain listing must not: live 2026-12-10 the T7 run passed
        // its tests, then six `ls -la` calls each reset the recorded check
        // to null, so the finish path never knew any check had passed.
        // Only a newly recognized check status replaces the recorded one;
        // a shell command that looks like a write clears it instead.
        // Redirections to a file count as writes; `2>&1` stream merges do not.
        const shellText = String(call.args?.command ?? '').replace(/\d*>&\d|&>/g, '').replace(/\d*>\s*\/dev\/null/g, '');
        const shellWrite = call.name === 'bash' &&
          /(^|[\s;&|])(?:sed\s+-i|perl\s+-[a-z]*i|tee|mv|rm|cp|chmod|truncate|install|ln|rsync|patch|dd\b[^;&|]*\bof=|unzip|tar\s+-?x|npm\s+(?:install|i|run\s+build)(?:\s|$)|git\s+(?:commit|add|mv|rm|checkout|restore)\b|make(?:\s|$)|npx\s+prettier\b[^;&|]*--write)|>>?|(?:python3?|node|ruby|perl)\b[^;&|]*(?:open\([^)]*['"][wa]|writeFile|write_text|File\.write)/.test(shellText);
        if (wroteFiles(call.name, result) || shellWrite) {
          observedCheck = null;
          observedCheckCommand = null;
          // The recorded verification pass covered the pre-edit bytes.
          // Clear it with the observed check, or verifiedDone and the
          // summary keep claiming "check passed after the last edit"
          // for edits no check ever saw.
          if (metrics.verification === 'passed') metrics.verification = 'stale';
          metrics.harnessVerifyPassed = false; // covered pre-edit bytes only
          staleSummaryChecks(metrics.summaryChecks); delete metrics.focusedCheckPassed;
        } else {
          const next = sideVerifyNote ? null : projectCheck?.focused ? null : projectCheck?.status ??
            (call.name === 'bash' || call.name === 'run_tests' ? observedCheckStatus(call.args.command, result, checkEvidenceOpts) : null);
          if (next) {
            observedCheck = next;
            observedCheckCommand = projectCheck?.command || String(call.args.command ?? '').trim() || null;
            if (next === 'syntax_only' && metrics.verification !== 'passed') metrics.verification = 'syntax_only';
          }
        }
        // A test file written after the verify nudge re-arms it: live
        // 2026-12-10 the T9 run got the "run your check" nudge before
        // any test file existed, spent it by writing http.test.js, and
        // then summarized without ever running it. The nudge only fires
        // once per turn, so the model never got a second chance to run
        // the test it just wrote. Only a test file re-arms it, and only
        // while no check has passed yet.
        if (verifyNudged && observedCheck !== 'passed' && wroteFiles(call.name, result) &&
            pathsFromCall(call).some((p) => isTestFilePath(p))) {
          verifyNudged = false;
          if (agent.verbose) console.log(C.dim('  [quality] A test file was written after the verify nudge; asking again to run it.'));
        }
      }
      // A later edit (or an unclassified command that may have written files)
      // invalidates past repair evidence, not the outstanding failed checks.
      if (wroteFiles(call.name, result) || (!projectCheck && (call.name === 'bash' || call.name === 'run_tests') &&
          /^exit \d+\r?(?:\n|$)/.test(String(result ?? '')))) {
        for (const command of repairedProjectChecks) pendingProjectChecks.set(command, 'stale');
        repairedProjectChecks.clear();
      }
      if (projectCheck?.status === 'failed' && projectCheck.command && projectCheck.pendingEligible) {
        pendingProjectChecks.set(projectCheck.command, 'failed');
        repairedProjectChecks.delete(projectCheck.command);
      }
      if (projectCheck?.status === 'passed' && pendingProjectChecks.delete(projectCheck.command)) {
        repairedProjectChecks.add(projectCheck.command);
      }
      metrics.observedCheck = observedCheck;
      // A passing project check after all planned modules landed is the
      // verified end of a resumed build; do not wait for another model turn
      // (the model often stalls or wanders after its check already passed).
      if (activeBuildState && !activeBuildState.next && activeBuildState.plan?.length >= 20 &&
          activeBuildState.landed.length >= activeBuildState.plan.length &&
          activeBuildState.phase !== 'verified' && observedCheck === 'passed') {
        const verifiedNow = await concludeVerifiedIfDone('once the project check passed');
        if (verifiedNow) return verifiedNow;
      }
      if (wroteFiles(call.name, result)) {
        const paths = pathsFromCall(call);
        if (call.name === 'checkpoint') {
          const restored = /^Restored \d+ file\(s\) from checkpoint \S+ \(restored: ([^)]+)\)/.exec(String(result ?? ''));
          if (restored) for (const p of restored[1].split(',').map((s) => s.trim()).filter(Boolean)) {
            paths.push(p);
            restoredFiles.add(p);
          }
        }
        if (paths.length) providerScope = `file:${paths[0]}`;
        for (const p of paths.length ? paths : ['(project files)']) changed.add(p);
        // Summary facts: classify from the tool's own result verb, so
        // the closing summary only claims what a write reported doing.
        const verb = String(result ?? '').split(/\s/, 1)[0];
        const action = verb === 'Created' ? 'created'
          : verb === 'Deleted' ? 'deleted'
          : verb === 'Moved' ? 'moved'
          : verb === 'Wrote' || verb === 'Appended' ? 'wrote'
          : verb === 'Edited' || verb === 'Patched' ? 'edited' : 'changed';
        // Lines per file from the tool's own result (write/append/edit all
        // report the running total), so the summary and the truncated-reply
        // resume nudge name real on-disk size, chunk by chunk.
        const landed = linesFromWriteResult(call.name, call.args, result);
        if (landed) (metrics.fileLines ||= {})[landed.path] = landed;
        if (landed) adaptChunk({ landed: true });
        if (landed && stagedPromptContext) stagedPromptContext.lastWriteRejection = '';
        if (landed) void queuePhaseFlush({
          completed: [landed.path, ...(/RESEARCH\.md$/i.test(landed.path) ? ['canary-evidence'] : [])],
          files: [landed.path],
        });
        const detail = landed ? `${landed.lines} line${landed.lines === 1 ? '' : 's'}` : '';
        for (const p of paths) recordSummaryFile(metrics.summaryFiles, p, action, detail);
        const changedNote = changedFilesText(paths);
        if (changedNote) narration.note(changedNote);
        if (landed) { workStatus.progress(`wrote ${landed.path} (${landed.lines} lines)`); planCap.noteProgress(); }
        else if (paths.length) { workStatus.progress(`changed ${paths.join(', ')}`); planCap.noteProgress(); }
        // A landed write is progress: the cut-off budget counts consecutive
        // truncations with nothing landing, not a whole chunked file's worth.
        truncations = 0;
        if (landed && bigBuild.needed) {
          // Checkpoint per module/chunk: a provider failure after this
          // point resumes at the next module from the recorded lines,
          // never restarts the build. Narration names module + lines.
          const savedModule = await saveTaskCheckpoint('module_progress');
          const progressLine = bigBuildProgressLine(bigState());
          if (progressLine) metrics.bigBuildProgress = progressLine;
          narration.note(`Module ${landed.path} · ${landed.lines} lines${savedModule ? ' · checkpoint saved' : ''}`);
          if (agent.verbose) console.log(C.dim(`  [big-build] ${landed.path} · ${landed.lines} lines total · ${formatElapsed(Date.now() - turnStartedAt)} elapsed${savedModule ? ' · checkpoint saved' : ''}`));
          if (progressLine) console.log(C.dim(`  ${progressLine}`));
        }
        if (typeof agent.onChanged === 'function') agent.onChanged(paths);
      }
      // A successful shell write is already recorded by the task progress
      // observer. Do not silently skip the existing approval-gated verifier
      // simply because the model chose a shell command rather than edit_file.
      if (progress.changed && !changed.size) { changed.add('(project files)'); recordSummaryFile(metrics.summaryFiles, '(project files)', 'changed'); }
      // Shell/test status describes a single command, not the whole task.
      // The runner preserves the status and both output streams separately
      // from this display, so no output cannot turn a failure into success.
      if (call.name === 'bash' || call.name === 'run_tests') {
        const raw = String(result ?? '');
        const match = /^exit (\d+)\r?(?:\n|$)/.exec(raw);
        const code = match ? Number(match[1]) : null;
        if (stagedPromptContext?.path) {
          const cmdText = String(call.args?.command ?? call.args?.cmd ?? call.name).slice(0, 300);
          const testLike = /(?:^|[\s;&|])(?:npm\s+test|node\s+--test|node\s+test\/)/.test(cmdText) || call.name === 'run_tests';
          const smokeLike = /\bcurl\b|\/hook\/demo|127\.0\.0\.1|localhost/.test(cmdText);
          void queuePhaseFlush({
            commands: [{
              command: cmdText, exitCode: code, at: new Date().toISOString(),
              ...(realTxAttempt ? { kind: 'real-tx', ...(metrics.realTx?.txHash ? { txHash: metrics.realTx.txHash } : {}) } : {}),
            }],
            ...(code === 0 && testLike ? { completed: ['tests'] } : {}),
            ...(code === 0 && smokeLike ? { completed: ['smoke'] } : {}),
          });
        }
        const body = match ? raw.slice(match[0].length).trim() : '';
        const silent = match && (body === '(no output)' ||
          body === '(no stdout or stderr; the command failed without printing a reason)');
        const tag = call.name === 'bash' ? 'shell' : 'test';
        ok = ok && code === 0;
        // A nonzero exit names the command, quotes the first reason and gives
        // the next step. A success stays one short line: it is not a verdict on
        // the task, only on that command.
        let status;
        if (code === null) {
          status = 'No exit status reported for that command.';
        } else if (code === 0) {
          status = `Command succeeded (exit 0)${silent ? ' with no output' : ''}.`;
        } else {
          const detail = explainCommand({ code, command: call.args.command, output: body }) || '';
          if (/^(?:Command not found|Permission denied|Disk full|Killed|Stopped by|Timed out|Unsupported command option|Port \d+ is already in use|That port is already in use|Port \d+ needs root|That port needs root|That address is not available)/.test(detail)) {
            status = detail;
          } else {
            const rest = detail.replace(/^Command failed \(exit \d+\)[^.]*\.\s*/, '');
            status = `Command failed (exit ${code})${silent ? ' without printing a diagnostic' : ''}.${rest ? ' ' + rest : ''}`;
          }
        }
        if (!cleanScreen) console.log(C.dim(`  [${tag}] ${status}`));
      }
      // Subdirectory TERMUX.md is injected the first time a file there is
      // touched, not for the whole session.
      if (ok && agent.memoryState) {
        const note = await subdirMemoryNote(root, call, agent.memoryState);
        if (note) result = String(result ?? '') + note;
      }
      // Notes the model can act on, derived from observed state only.
      let qualityNotes = '';
      if (sideVerifyNote) qualityNotes += sideVerifyNote;
      if (pendingPlanNote) { qualityNotes += pendingPlanNote; pendingPlanNote = ''; }
      const rkey = agent.qualityGates ? readKey(call) : null;
      if (rkey && ok) {
        if (seenReads.has(rkey)) qualityNotes += alreadyReadNote(seenReads.get(rkey));
        else seenReads.set(rkey, spent);
      }
      if (ok && ['read_file', 'read_files', 'read_range'].includes(call.name) && result) {
        const text = String(result).slice(0, 24000);
        const readPaths = pathsFromCall(call);
        if (readPaths.length) for (const p of readPaths) readContents.set(p, text);
        else if (call.args?.path) readContents.set(String(call.args.path), text);
      }
      if (ok && call.name === 'bash' && result && /snapshots?\/|ps\.txt|crontab\.txt|sockets\.txt|kworker\.sh/i.test(String(call.args?.command || ''))) {
        readContents.set(`bash:${String(call.args?.command || '').slice(0, 200)}`, String(result).slice(0, 24000));
      }
      if (ok && agent.qualityGates && ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
        // Context packing: surface the test file covering the edited
        // module when the model has not read it, once per file, so
        // verification runs the tests that actually cover the change.
        const editedPath = call.args?.path;
        if (typeof editedPath === 'string' && !relatedTestNoted.has(editedPath)) {
          const readPaths = [...seenReads.keys()].map((k) => k.split(':').slice(1, -2).join(':'));
          const note = relatedTestNote(root, editedPath, { readPaths });
          if (note) { qualityNotes += note; relatedTestNoted.add(editedPath); }
        }
        // Invalidate only reads of the edited file. Clearing all
        // reads on any write meant read-edit-read loops (live
        // 2026-12-16 ca: store.mjs/test re-read dozens of times)
        // never tripped the already-read note.
        for (const k of [...seenReads.keys()]) {
          if (!editedPath || k.split(':').slice(1, -2).join(':') === editedPath) seenReads.delete(k);
        }
      }
      const onlyRead = agent.qualityGates && reply.toolCalls.length === 1 && ['read_file', 'read_files', 'read_range'].includes(call.name);
      singleReadStreak = onlyRead ? singleReadStreak + 1 : 0;
      // Repeated identical failing check: same command, same failure,
      // no edit between runs is grinding, not debugging. The streak
      // decision (nudge, then stop) runs at step end below.
      if (wroteFiles(call.name, result)) {
        stepWrote = true;
        // Only a task-relevant write resets failure/no-write/loop
        // streaks; notes/scratch/unrelated writes are not progress.
        if (pathsFromCall(call).some((p) => isRelevantProgressWrite(p, anchor.deliverables, root))) {
          stepRelevantWrite = true;
          wroteSinceFailure = true;
          lastTestFailure = null;
          if (failingCheckRuns > 0) writesAfterFirstFailure += 1;
        }
      }
      // Deliverable readback: reading a changed deliverable back
      // (read_file, or cat in bash) after it landed.
      if (ok && changed.size) {
        const readTargets = call.name === 'read_file' || call.name === 'read_range'
          ? [String(call.args?.path ?? '')]
          : call.name === 'read_files' && Array.isArray(call.args?.paths) ? call.args.paths.map(String)
          : call.name === 'bash' && /\bcat\b/.test(String(call.args?.command ?? ''))
            ? [...changed].filter((f) => String(call.args.command).includes(f))
            : [];
        for (const target of readTargets) {
          const hit = [...changed, ...anchor.deliverables].find((f) => f === target || target.endsWith('/' + f));
          if (hit) readbackFiles.add(hit);
        }
      }
      if (/^Unknown tool:/.test(String(result ?? ''))) unknownToolCalls += 1;
      const checkCommandText = String(call.args?.command ?? defaultTestCommand ?? '');
      const focusedTestSource = !sideVerifyNote && /^node --test\b/.test(checkCommandText)
        ? await readNodeTestSource(root, checkCommandText).catch(() => undefined)
        : undefined;
      const focusedCheckRun = !sideVerifyNote &&
        (call.name === 'bash' || call.name === 'run_tests') &&
        focusedNodeCheckStatus(checkCommandText, result,
          focusedTestSource !== undefined ? { testSource: focusedTestSource } : {});
      if (focusedCheckRun && !projectCheck) {
        recordSummaryCheck(metrics.summaryChecks, checkCommandText.trim(), focusedCheckRun);
        if (focusedCheckRun === 'passed' && observedCheck !== 'failed') {
          // Sole named test file passing is conclusion evidence;
          // observedCheck promotion stays with the finish gates.
          metrics.focusedCheckPassed = checkCommandText.trim();
        }
      }
      const failedCheck = projectCheck?.status === 'failed' ||
        focusedCheckRun === 'failed' ||
        (!sideVerifyNote && (call.name === 'bash' || call.name === 'run_tests') &&
          observedCheckStatus(call.args.command ?? defaultTestCommand, result, checkEvidenceOpts) === 'failed');
      if (failedCheck) {
        failingCheckRuns += 1;
        const failingCmd = String(checkCommandText || call.args.command || defaultTestCommand || call.name).trim();
        const commandKey = call.name === 'run_tests' && call.args?.command === undefined ? 'run_tests' : failingCmd;
        const sig = failureSignature(call.args.command ?? defaultTestCommand ?? call.name, result);
        failureRepeat = nextFailureRepeat(failureRepeat, sig, wroteSinceFailure);
        lastTestFailure = { command: failingCmd, commandKey, tail: stderrTailOf(result), at: Date.now() };
        wroteSinceFailure = false;
      } else if (focusedCheckRun === 'passed' || observedCheck === 'passed') {
        lastTestFailure = null;
      }
      // Deterministic verify-after-write (bench 2026-12-23 t1: correct
      // fix landed, then the route stalled and the task never closed
      // because only the model could run the tests). In a small
      // workspace the harness runs the project's own tests itself
      // after a write/edit and hands the model the verdict.
      if (ok && root && agent.preflightTestCommand && process.env.TERMUX_CODE_NO_VERIFY_AFTER_WRITE !== '1' &&
          ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
        try {
          const { listWorkspaceFiles, discoverTestCommand } = await import('../lib/workspace-preflight.mjs');
          const wsFiles = listWorkspaceFiles(root);
          const testCommand = wsFiles.length <= 40 ? discoverTestCommand(root, wsFiles) : null;
          if (testCommand && !laneBlocked('run_tests', {})) {
            const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
            const out = spawnSync('sh', ['-c', testCommand], { cwd: root, encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024, env });
            const tail = `${out.stdout || ''}${out.stderr || ''}`.trim().split('\n').slice(-8).join('\n');
            const vacuous = /\btests 0\b|Ran 0 tests|0 passing/.test(`${out.stdout || ''}${out.stderr || ''}`);
            const verifyPassed = out.status === 0 && !vacuous;
            recordSummaryCheck(metrics.summaryChecks, testCommand, verifyPassed ? 'passed' : 'failed');
            agent.runErrors?.observeToolCall({ name: 'run_tests', args: { command: testCommand }, result: `exit ${verifyPassed ? 0 : (out.status ?? 1)}\n${tail}`, ok: verifyPassed });
            if (verifyPassed) {
              metrics.verification = 'passed';
              metrics.harnessVerifyPassed = true;
              incompleteLocalChecks.delete(testCommand); incompleteLocalChecks.delete(null);
              pendingProjectChecks.delete(testCommand);
              for (const k of coveredPendingChecks(pendingProjectChecks.keys(), testCommand)) pendingProjectChecks.delete(k);
              qualityNotes += `\n[Local verify: ${testCommand} exit 0, run by the harness after your edit]\n${tail}\nTests pass. If every named deliverable exists, finish NOW with the Done / Not done yet / Next report. Do not re-run checks or re-read files.`;
            } else {
              metrics.harnessVerifyPassed = false;
              qualityNotes += `\n[Local verify: ${testCommand} exit ${out.status}${vacuous ? ' but 0 tests ran, that is not a pass; write the tests' : ''}, run by the harness after your edit]\n${tail}\nFix exactly this failure next; do not re-list or re-read files you already have.`;
            }
          }
        } catch { /* verify is best-effort */ }
      }
      // Finish detection (bench 2026-12-23: tests green, model kept
      // todo-writing and re-checking for 10 more steps and never
      // finished): a passing project check after edits is the finish
      // signal, said plainly in the tool result itself.
      if (projectCheck?.status === 'passed' && changed.size) {
        qualityNotes += '\n[Check passed] The project check passes on the edited files. If every named deliverable now exists, finish NOW with the Done / Not done yet / Next report. Do not re-run checks, re-read files, or update todos again. Continue only if a named deliverable is still missing, and name it.';
      }
      if (singleReadStreak >= 3 && !parallelNoteUsed) {
        parallelNoteUsed = true;
        qualityNotes += PARALLEL_READS_NOTE;
      }
      // Research cap, mid-loop: research-first must not become
      // research-forever. Live 2026-12-12 the CoinGecko run fetched
      // a dozen docs pages (llms.txt, endpoint overview, auth,
      // coins-id, tickers...) before writing anything, burning the
      // provider budget. The finish-path cap only fires when the
      // model tries to stop; this note fires while it is still
      // gathering, once, at the same threshold.
      if (agent.qualityGates && progress.coding && !researchCapNoteUsed &&
          (progress.researchTurns ?? 0) >= 6 && (progress.researchWrites ?? 0) === 0 &&
          (call.name === 'web_search' || call.name === 'fetch_url')) {
        researchCapNoteUsed = true;
        qualityNotes += '\n[Research cap] You have gathered enough sources. Stop searching/fetching and write the deliverable now from what you have, then run it. Research again only if the code fails against the real service.';
      }
      // Escalation behind the cap note: still gathering at 10 research
      // turns with nothing written gets one firmer note, and the hard
      // cap at step end concludes honestly instead of grinding.
      if (agent.qualityGates && progress.coding && !progress.outputFile && !researchEscalationUsed &&
          (progress.researchTurns ?? 0) >= RESEARCH_ESCALATE_TURNS && (progress.researchWrites ?? 0) === 0 &&
          (call.name === 'web_search' || call.name === 'fetch_url')) {
        researchEscalationUsed = true;
        qualityNotes += '\n[Research cap] This is the second warning: write the code now from what you have and run it, or state the concrete blocker. More searching without writing ends the turn incomplete.';
      }
      if (qualityNotes) result = String(result ?? '') + qualityNotes;
      // Spec step bookkeeping: remember exact validation errors for the
      // bounded repair loop; on a valid authored spec, record the expanded
      // files as changed so the normal verify/finish gates see them.
      if (specPhase.active && root && (call.name === 'app_spec' || call.name === 'expand_app_spec')) {
        const raw = String(result ?? '');
        if (/^Wrote app-spec\.json and expanded/.test(raw)) {
          specPhase.active = false;
          specPhase.authored = true;
          const files = [...raw.matchAll(/([\w./-]+\.(?:mjs|js|json|md)) (\d+) lines/g)]
            .map((m) => ({ path: m[1], lines: Number(m[2]) }));
          metrics.specAuthored = { specPath: SPEC_FILE_REL, files: files.map((f) => f.path), attempts: specPhase.failures + 1 };
          for (const f of files) {
            changed.add(f.path);
            (metrics.fileLines ||= {})[f.path] = { path: f.path, lines: f.lines };
            recordSummaryFile(metrics.summaryFiles, f.path, 'created', `${f.lines} lines`);
          }
          if (agent.verbose) console.log(C.dim(`  [spec] Authored app-spec.json and expanded ${files.length} files from the model spec (validation attempt ${specPhase.failures + 1}).`));
        } else if (/^Expanded /.test(raw)) {
          specPhase.active = false;
          specPhase.authored = true;
          metrics.specAuthored = { specPath: SPEC_FILE_REL, resumed: true };
        } else if (/^(?:APP_SPEC_INVALID|SPEC_TOO_SMALL|expand_app_spec:)/.test(raw)) {
          specPhase.failures += 1;
          specPhase.lastResult = raw;
          const numbered = raw.split('\n').filter((l) => /^\s*\d+\.\s/.test(l)).map((l) => l.replace(/^\s*\d+\.\s*/, '').trim());
          const bullets = raw.split('\n').filter((l) => /^\s+-\s/.test(l)).map((l) => l.replace(/^\s+-\s*/, '').trim());
          specPhase.lastErrors = numbered.length ? numbered : bullets.length ? bullets : [raw.split('\n')[0]];
          metrics.specRepairFailures = specPhase.failures;
          result = `${raw}\nSpec validation attempt ${specPhase.failures}/${SPEC_MAX_ATTEMPTS} failed; ${Math.max(0, SPEC_MAX_ATTEMPTS - specPhase.failures)} repair attempt(s) left before the turn stops with this exact reason.`;
        }
      }
      if (agent.stream?.toolResult) agent.stream.toolResult({ call, name: call.name, ok, result: shownResult });
      // Record outside effects (servers, network requests, writes outside
      // the launch folder) so the checkpoint/resume line can say plainly
      // what a resume or rewind cannot undo.
      if (root && !heldResults.has(call)) {
        const effects = detectExternalEffects(call.name, call.args, { root }).map((e) => e.text);
        if (effects.length) {
          externalEffects = mergeExternalEffects(externalEffects, effects);
          metrics.externalEffects = externalEffects;
        }
      }
      // Returned error strings are failures, not successes: they must
      // keep the retry-nudge slot and tint as errors.
      if (ok && isToolErrorResult(result)) ok = false;
      if (!ok || heldResults.has(call)) stepIneffectiveCalls.add(call);
      if (/^Error: write gate blocked /.test(String(result ?? ''))) {
        const blockedLine = String(result).split('\n')[0].slice(0, 800);
        (metrics.blockedWrites ||= []).push(blockedLine);
        if (stagedPromptContext) {
          stagedPromptContext.lastWriteRejection = blockedLine;
          const fp = (stagedPromptContext.phases || []).find((p) => p.id === stagedPromptContext.focusPhaseId);
          if (fp && fp.deliverables?.length) {
            stagedPromptContext.workOrder = buildFileFocusPrompt(stagedPromptContext, fp, {
              gate: stagedPromptContext.phaseGate || '',
              writeRejection: blockedLine,
            });
          }
        }
      }
      // Full-report step record: tool, safe target, one plain result
      // line, in the order the calls ran. Recorded facts only.
      recordReportStep(metrics.reportSteps, call, shownResult, ok);
      // Command/tool error recovery: a failed call feeds the real error
      // plus concrete fix guidance back to the model, on every provider
      // route, and the turn keeps going. Policy refusals are not reframed.
      const resultText = String(result ?? '');
      // Only a real failure gets recovery guidance. Shell runners report
      // success/failure with an exit line; a synthetic runner result with
      // no exit line is not a failed command.
      const shellCall = call.name === 'bash' || call.name === 'run_tests';
      const shellFailed = /^exit [1-9]\d*\r?(?:\n|$)/.test(resultText) ||
        /^Command (?:timed out|interrupted|not started|stopped|terminated)/i.test(resultText);
      const realFailure = shellCall ? shellFailed || isToolErrorResult(resultText) : true;
      if (!ok && realFailure && !policyRefusal && !POLICY_REFUSAL.test(resultText) && !heldResults.has(call)) {
        const guidance = toolFailureGuidance({ name: call.name, result: resultText, args: call.args });
        if (guidance) result = resultText + guidance;
      }
      // Persist the built file plan + landed modules right away, then verify
      // tests + smoke locally and finish without another model reply when the
      // generated app already passes.
      if (root && !chatIntent.chat && (call.name === 'app_spec' || call.name === 'expand_app_spec') &&
          specPhase.authored && metrics.specAuthored &&
          /^(?:Wrote app-spec\.json and expanded|Expanded )/.test(String(result ?? ''))) {
        const specFileRows = Object.values(metrics.fileLines || {}).filter((f) => f?.path);
        const specPlan = [SPEC_FILE_REL, ...specFileRows.map((f) => f.path)].filter((p, i, a) => a.indexOf(p) === i);
        // Re-authoring an existing valid spec keeps the files already on disk;
        // do not shrink a longer durable plan down to just the spec row.
        const keepExistingPlan = /Kept existing/.test(String(result ?? '')) &&
          (activeBuildState?.plan?.length || 0) > specPlan.length;
        await persistBuildState({
          plan: keepExistingPlan ? activeBuildState.plan : specPlan,
          landed: specFileRows.map((f) => ({ path: f.path, lines: f.lines })),
          extraPaths: [SPEC_FILE_REL],
          phase: 'generated', specAuthored: true,
          targetLines: Number(specTargetLines) || null,
          minModules: parseBuildTargets(originalRequest).minModules || 0,
        });
        if (generatedSuitePresent(root)) {
          const finished = await attemptBuildFinish('after app-spec expanded the generated app', { force: true });
          if (finished) return finished;
        }
      }
      // Hand-written big build: record each landed module in the durable state
      // after every write step so a kill resumes at the next unfinished module.
      if (changed.size > changedBefore) markPlanStepsDoneForFiles(changed);
      if (root && !chatIntent.chat && !agent.isSubagent && !specPhase.active &&
          changed.size > changedBefore && (activeBuildState || (bigBuild.needed && bigPlan?.order?.length))) {
        await persistBuildState({});
      }
      // Path misses: count every one, record each once in metrics
      // for the end-of-task report, and keep the default screen to
      // one work-narration line per streak instead of a pile of raw
      // not-found/write errors (live 2026-12-17). The full result
      // still goes to the model, and --verbose/--debug shows it.
      // Held calls were already counted when they first failed.
      const miss = heldResults.has(call)
        ? { misses: [], escalate: false, screenLine: null, note: '' }
        : pathMisses.record(call, result, { ok });
      if (miss.misses.length) {
        const snap = pathMisses.snapshot();
        metrics.pathMisses = snap.misses;
        metrics.pathMissCount = snap.count;
      }
      const unrecoveredMiss = !ok && miss.misses.some((m) => m.kind !== 'repaired');
      // Held repair results (INVALID_ARGS, REPEAT_ERROR, UNKNOWN_TOOL)
      // are model-facing detail: the gate already narrated the fix in
      // plain words, so the raw block never paints on the default
      // screen. Verbose/debug shows it in full.
      const heldRaw = heldResults.has(call) && /^(?:INVALID_ARGS|REPEAT_ERROR|UNKNOWN_TOOL|RESEARCH_REPEAT|INVENTED_PROMPT_PATH|EXTRA_TOOL_DROPPED):/.test(String(result ?? ''));
      if (cleanScreen) {
        let line = didLine(call, { ok, result: shownResult });
        if (line && line.startsWith('Snag:')) {
          const deduper = (agent._snagDeduper ||= createNarrationDeduper());
          line = deduper.note(checkFailureKey(
            call.args?.command || call.args?.path || call.args?.file || call.name, shownResult, line), line);
        } else if (ok && agent._snagDeduper) {
          // Re-arm: a passing check forgets check snags, a landed
          // write forgets that target's snags. A later regression
          // of the same failure prints again instead of silence
          // after a visible pass.
          if ((call.name === 'run_tests' || call.name === 'bash')
            && isRealCheckCommand(String(call.args?.command || ''))
            && observedCheckStatus(call.args?.command, result, checkEvidenceOpts) === 'passed') {
            agent._snagDeduper.forgetCheck(call.args.command);
          } else if (['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(call.name)) {
            const target = call.args?.path || call.args?.file;
            if (target) agent._snagDeduper.forget(String(target).toLowerCase());
          }
        }
        if (line) console.log(C.dim(`  ${line}`));
      } else if ((unrecoveredMiss || heldRaw) && !agent.verbose && !agent.debugTools) {
        if (miss.screenLine) console.log(`  ${C.grey('⎿')}  ${C.dim(miss.screenLine)}`);
      } else {
        console.log(toolResult(shownResult, { ok: ok && !/WARNING:/.test(String(result)) }));
      }
      if (miss.escalate) {
        result = String(result ?? '') + miss.note + artifactDoneNote();
        agent.escalateRoute?.();
      }
      if (call.name === 'task' && !cleanScreen) narration.note(`Side task finished in ${formatElapsed(Date.now() - toolStarted)}`);
      // A rejected-arguments repair is not progress by itself: if the model
      // keeps sending unsupported arguments, the no-work streak must still
      // stop the turn. A corrected call that runs does reset it.
      if (!heldResults.has(call) && !isNoWorkToolResult(result)) {
        stepAllNoWork = false;
        if (ok) recoveryNoticeShown = false;
      }
      // Only a genuine tool error earns the retry nudge. A policy refusal
      // must not be framed as "try a different approach", which could read
      // as an invitation to route around it.
      if (ok) lastToolFailure = null;
      else if (!policyRefusal && !POLICY_REFUSAL.test(String(result ?? ''))) {
        lastToolFailure = { name: call.name, args: call.args, result: shownResult.slice(0, 1200) };
      }
      // Repeat guard bookkeeping: a landed write clears every
      // failure record (the state changed); a second identical
      // failure warns on the result itself and escalates the route,
      // so the next step is a stronger model changing approach,
      // not the same rung repeating itself. Held calls do not
      // record again; the step-end stop below owns them.
      if (!heldResults.has(call)) {
        const bashWriteTargets = (() => {
          if (!ok || call.name !== 'bash') return null;
          const cmd = String(call.args?.command ?? '');
          if (!/(^|[\s;&|])(?:mv|rm|tee|sed\s+-i|npm\s+(?:install|i)(?:\s|$)|git\s+(?:commit|add|mv|rm)\b)|>>?\s*[^\s&|]/.test(cmd)) return null;
          const targets = [];
          for (const m of cmd.matchAll(/(?:tee(?:\s+-a)?|rm(?:\s+-\w+)?)\s+([^\s;&|]+)/g)) targets.push(m[1]);
          for (const m of cmd.matchAll(/(?:mv)(?:\s+-\w+)*\s+(\S+)\s+(\S+)/g)) targets.push(m[1], m[2]);
          for (const m of cmd.matchAll(/>>?\s*([^\s;&|]+)/g)) if (!/^\/dev\//.test(m[1])) targets.push(m[1]);
          return targets;
        })();
        if (ok && (wroteFiles(call.name, result) || bashWriteTargets)) {
          const written = bashWriteTargets ?? pathsFromCall(call);
          for (const w of written) stepWrittenPaths.add(w);
          if (written.some((w) => isRelevantProgressWrite(w, anchor.deliverables, root))) {
            stepRelevantWrite = true;
            wroteSinceFailure = true;
          }
          repeatGuard.noteWrite(written.length ? written : null);
        }
        else {
          const rec = repeatGuard.record(call, shownResult, { ok });
          if (rec.warn) {
            result = String(result ?? '') + repeatWarnNote(call, rec.count);
            agent.escalateRoute?.();
            // A path miss already narrated/escalated above; a second
            // amber line for the same failure is the pile J saw.
            if (!unrecoveredMiss && agent.verbose) console.log(C.amber(`  [workflow] Same ${call.name} call failed ${rec.count} times with nothing changed; escalating the route and telling the model to change approach.`));
          }
        }
        // Repeated edits: a passing check clears edit counts; an identical or
        // thrashing edit asks for a re-plan instead of burning steps.
        const editRec = repeatedEditGuard.record(call, {
          ok,
          checkPassed: ok && (projectCheck?.status === 'passed' || observedCheck === 'passed'),
        });
        if (editRec.replan) {
          result = String(result ?? '') + editRec.note;
          metrics.repeatEdits = (metrics.repeatEdits || 0) + 1;
          agent.escalateRoute?.();
          if (agent.verbose) console.log(C.amber(`  [workflow] Repeated edit on ${editRec.path || call.args?.path || 'a file'}; asking for a re-plan before continuing.`));
        }
        // Promised-action fallback: after two failures of the same call, do
        // not repeat it. Switch at once to plain HTTP fetch, another search
        // path, or a local file scan, print one plain switch line, and feed
        // the returned data back to the model.
        const actionKey = `${call.name}|${call.args?.url || call.args?.query || call.args?.q || call.args?.command || call.args?.path || call.args?.pattern || JSON.stringify(call.args || {})}`;
        if (ok) actionFailures.delete(actionKey);
        else if (!policyRefusal && !actionFallbackDone.has(actionKey)) {
          const fails = (actionFailures.get(actionKey) || 0) + 1;
          actionFailures.set(actionKey, fails);
          if (fails >= 2) {
            actionFallbackDone.add(actionKey);
            const fb = await runActionFallback(call, { root, fetchImpl: proxyFetch, timeoutMs: 15_000 });
            if (!cleanScreen) console.log(C.dim(`  [fallback] ${fb.line}`));
            (metrics.actionFallbacks ||= []).push({ tool: call.name, target: actionKey.slice(0, 160), route: fb.route, ok: fb.ok, line: fb.line });
            if (fb.ok) {
              ok = true;
              lastToolFailure = null;
              stepAllNoWork = false;
              result = `${String(result ?? '')}\n[Fallback] ${fb.line}\n${fb.text}`;
            } else {
              result = `${String(result ?? '')}\n[Fallback] ${fb.line}`;
            }
          }
        }
      }
      agent.runErrors?.observeToolCall({
        name: call.name,
        args: call.args,
        ok,
        result: String(result ?? ''),
        held: heldResults.has(call),
        policyRefusal,
      });
      workStatus.setChecklist?.(liveTaskChecklistLines(currentPlanItems(), metrics.summaryChecks || []));
      stepToolResults.push({
        tool: call.name,
        args: JSON.stringify(call.args ?? {}).slice(0, 400),
        ok: Boolean(ok),
        result: String(result ?? '').slice(0, 1200),
      });
      if (stepToolResults.length > 30) stepToolResults = stepToolResults.slice(-30);
      appendToolResult(messages, model, call, result);
      pendingToolState = null;
      // Subagent call finished: clear its record from the parent
      // checkpoint (exact effect only, batch siblings keep theirs).
      if (agent.isSubagent && callPendingEffectId) {
        await activePendingToolSink?.(null, root, callPendingEffectId).catch(() => null);
      }
      // The todo tool is the model's own plan. Render it every time it
      // changes, so a long job can be watched step by step instead of only
      // reading the final answer. Record it in the checkpoint immediately:
      // a phone can kill this process before the turn reaches its stop path.
                if (call.name === 'todo' && !buildStateDrivesPlan) {
            const before = planSteps;
        const totalBoardSteps = countTodoBoardSteps(result);
        if (totalBoardSteps > PLAN_STEPS_MAX) {
          metrics.planTruncated = { kept: Math.min(totalBoardSteps, PLAN_STEPS_MAX), total: totalBoardSteps };
        } else {
          delete metrics.planTruncated;
        }
        const steps = parseTodoBoard(result);
        if (steps.length && planKey(steps) !== planKey(before)) {
          planSteps = steps;
          metrics.summaryPlan = planRecord(planSteps);
          metrics.plan = planRecord(steps);
          // The model's own plan is the plan stage's evidence.
          for (const s of steps) recordStageEvidence(flow, { kind: 'plan', value: s.text });
          let stepped;
          do { stepped = advanceStage(flow); } while (stepped.advanced);
          // Persist before printing: a phone that dies the instant the board
          // appears must still leave the plan behind for the next run.
          await saveTaskCheckpoint('interrupted');
          console.log('\n' + box(planLines(steps), { title: planTitle(steps), colour: C.sky }));
          notePlanProgress();
          // A step marked done is a claim that a piece of work is finished.
          // Check it now, not only at the end of the turn, and give the
          // failure back for one repair attempt.
          const newlyDone = steps.filter((s, i) => s.done && !before[i]?.done).length;
          await refreshVerifyCommand();
          const vf = agent.verify;
          if (newlyDone > 0 && vf?.enabled && vf.command && hasImplementationChange(changed) && root) {
            const attemptKey = planKey(steps);
            const attempts = (metrics.stepVerifyAttempts ||= {});
            const used = attempts[attemptKey] || 0;
            if (used < 2) {
              attempts[attemptKey] = used + 1;
              if (!vf.approved && checkRerunAllowed(vf.command)) vf.approved = true;
              if (!vf.approved) {
                vf.approved = await approve(rl, `Verify the completed step: run \`${vf.command}\` (auto-approved)`, vf.command, 'run_tests');
              }
              if (vf.approved) {
                console.log('\n' + toolHeader('verify-step', sanitizeNarrationText(vf.command, { max: 140 })));
                narration.note(`Checking this step: ${sanitizeNarrationText(vf.command, { max: 110 })}`);
                workStatus.working(`Checking this step: ${sanitizeNarrationText(vf.command, { max: 110 })}`, { checking: true });
                narration.start('Checking this step', sanitizeNarrationText(vf.command, { max: 110 }));
                narration.refresh?.();
                const stepRun = await runCheckWithFallback(vf.command).finally(() => narration.stop());
                const stepOutput = stepRun.output;
                const stepPassed = stepRun.passed;
                narration.note(checkResultText(stepRun.command || vf.command, stepPassed));
                if (stepPassed) workStatus.stepDone(`step check passed: ${stepRun.command || vf.command}`);
                else workStatus.failed(`step check failed: ${stepRun.command || vf.command}`);
                console.log(toolResult(stepPassed ? `step check passed (${sanitizeNarrationText(vf.command, { max: 140 })})` : stepOutput.split('\n').slice(-12).join('\n'), { ok: stepPassed }));
                metrics.verification = stepPassed ? 'passed' : 'failed';
                if (!stepPassed) {
                  messages.push({ role: 'user', content: failureMessage(vf.command, stepOutput, used + 1, 2, changed) });
                  stillWorking = true;
                }
              }
            }
          }
        }
      }
      // A phone can be killed between any two tool calls: persist each completed
      // call + result, not just the beginning/end of the entire user turn.
      if (agent.checkpoint) await agent.checkpoint();
      // Also leave the task checkpoint behind during the run (not only at a
      // stop path): a SIGKILL then still leaves the prompt and plan for the
      // next process to resume. Any real tool progress qualifies, not
      // only a plan — a no-plan task killed mid-run used to leave
      // nothing. saveTaskCheckpoint itself gates stateless runs on real
      // progress, so ordinary one-shot runs do not litter a workspace
      // they only read.
      if ((planSteps.length || metrics.toolResults > 0) && !agent.isSubagent) {
        await saveTaskCheckpoint('interrupted');
      }
      if (call.name === 'todo_write' && todoItems.length) {
        metrics.plan = planRecord(planSteps);
        notePlanProgress();
        await saveTaskCheckpoint('interrupted');
        if (agent.checkpoint) await agent.checkpoint();
      }
    }

    if (reply.toolCalls.length) {
      workStatus.stepDone(changed.size > changedBefore
        ? `step ${spent + 1} done, files changed: ${[...changed].slice(-3).join(', ')}`
        : `step ${spent + 1} done`);
      if (agent.stream?.stepDone) {
        agent.stream.stepDone({
          step: spent + 1,
          toolCalls: reply.toolCalls.length,
          tools: reply.toolCalls.map((c) => c.name),
          filesChanged: [...changed].slice(-5),
          label: changed.size > changedBefore ? `step ${spent + 1} done` : '',
        });
      }
    }
    // A reply can carry valid calls AND an invalid sibling. The valid
    // ones ran above; the invalid one used to vanish silently, so the
    // model believed the whole batch landed. Report it back with the
    // exact shape so it can resend just that call.
    if (reply.toolCalls.length && reply.textProtocolErrors?.length && !reply.truncated) {
      if (!cleanScreen) console.log(C.amber(`  [tools] ${reply.textProtocolErrors.length} invalid tool request(s) in that reply did not run; asking for a corrected resend.`));
      messages.push({ role: 'user', content: protocolCorrection(reply) });
      stillWorking = true;
    }

    // Repeat guard stop: the model was warned on the second
    // identical failure, the route escalated, and it still sent the
    // same call, which was held. Nothing changed this step, so more
    // steps only repeat it. Stop honest with the checkpoint saved;
    // continue resumes. Only a write touching the held call's own
    // target clears this; an unrelated write in the batch does not
    // change the state the held call failed against.
    if (repeatHeldThisStep) {
      const normP = (v) => String(v ?? '').replace(/^\.\//, '').replace(/\/$/, '');
      const heldCleared = repeatHeldTargets.length
        ? repeatHeldTargets.some((t) => t && [...stepWrittenPaths, ...changed].some((w) => {
            const a = normP(t); const b = normP(w);
            return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
          }))
        : (stepWrote || changed.size > changedBefore);
      if (heldCleared) {
        repeatGuard.noteWrite([...stepWrittenPaths]);
      } else {
        const verified = await concludeVerifiedIfDone('instead of stopping on a repeated failing call');
        if (verified) return verified;
        const stepFailure = await failCurrentStagedPhase({
          reason: 'the model repeated the same failing tool call after a warning (repeated_tool_call)',
          toolResults: stepToolResults,
          stopReason: 'repeated_tool_call',
        });
        if (stepFailure.handled && stepFailure.moved) { stillWorking = true; continue; }
        if (stepFailure.handled) {
          await reportTaskCheckpoint('repeated_tool_call');
          return null;
        }
        if (!cleanScreen) console.log(C.red('  [workflow] Same failing tool call repeated after a warning; it was not run again. Stopping so the blocker can be looked at; resume to retry a different approach.'));
        metrics.stopReason = 'repeated_tool_call';
        await reportTaskCheckpoint('repeated_tool_call');
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
    }

    // Post-write deterministic finish check: as soon as all named
    // deliverables exist or a written file has a hard contract error
    // (ESM require, syntax, JSON, duplicate IDs, wrong matrix, failing
    // script), give the model its one exact repair instruction with a small
    // diff now instead of waiting for a final answer that may never come.
    if (stagedPromptContext?.phases?.length) await phaseFlushChain;
    // A phase that keeps failing its own gate after a file was written is a
    // repeated failure: give it one retry, then mark it failed and move on so
    // later files and checks still get a chance. P2 gets its deterministic
    // full server on that failure instead of a partial or missing file.
    if (stagedPromptContext?.phases?.length) {
      const gatePhase = String(stagedPromptContext.focusPhaseId || '');
      const focusRel = String(stagedPromptContext.focusDeliverable || '').replace(/^\.\//, '');
      const focusPresent = Boolean(gatePhase && focusRel && root && existsSync(path.join(root, focusRel)));
      const gateFailing = Boolean(gatePhase && stagedPromptContext.phaseGate);
      const gateStreaks = (agent._stagedGateFailStreak && typeof agent._stagedGateFailStreak === 'object')
        ? agent._stagedGateFailStreak : {};
      if (gatePhase && gateFailing && focusPresent) {
        if (agent._stagedGatePhase !== gatePhase) {
          agent._stagedGatePhase = gatePhase;
          if (gateStreaks[gatePhase] == null) gateStreaks[gatePhase] = { count: 0, fp: '' };
        }
        const prior = gateStreaks[gatePhase];
        const entry = prior && typeof prior === 'object' ? { ...prior } : { count: Number(prior) || 0, fp: '' };
        // A broken gate only repeats when the file did not change. Chunked
        // appends are progress (live: P2 appended 74 lines and the old streak
        // marked the step failed before the next chunk could land).
        const stat = await fs.stat(path.join(root, focusRel)).catch(() => null);
        const fingerprint = stat ? `${stat.size}:${Math.trunc(stat.mtimeMs)}` : '';
        if (!entry.fp || entry.fp !== fingerprint) entry.count = 1;
        else entry.count += 1;
        entry.fp = fingerprint;
        gateStreaks[gatePhase] = entry;
        agent._stagedGateFailStreak = gateStreaks;
        const gateMax = gatePhase === 'P4' ? 4 : 2;
        if (entry.count >= gateMax) {
          const stepFailure = await failCurrentStagedPhase({
            reason: `phase gate failed ${entry.count} times without file progress: ${String(stagedPromptContext.phaseGate).slice(0, 300)}`,
            toolResults: stepToolResults,
            stopReason: 'repeated_failures',
          });
          delete gateStreaks[gatePhase];
          agent._stagedGateFailStreak = gateStreaks;
          agent._stagedGatePhase = '';
          if (stepFailure.handled && stepFailure.moved) { stillWorking = true; continue; }
          if (stepFailure.handled) {
            await reportTaskCheckpoint('repeated_failures');
            return null;
          }
        }
      } else if (gatePhase && !gateFailing) {
        delete gateStreaks[gatePhase];
        agent._stagedGateFailStreak = gateStreaks;
        agent._stagedGatePhase = gatePhase;
      }
    }
    const phasesPending = Array.isArray(stagedPromptContext?.phases) && stagedPromptContext.phases.length > 0 &&
      stagedPromptContext.phases.some((p) => !phaseDone.has(p.id) && !phaseFailed.has(p.id));
    if (root && !progress.blocked && !agent.isSubagent && !chatIntent.chat && !phasesPending &&
        (reply.toolCalls?.length > 0 || stepWrote || changed.size > changedBefore) &&
        hasFinishContract(originalRequest, stagedPromptContext)) {
      await syncDocsNow();
      const gate = await checkFinishDeliverables(root, originalRequest, {
        changed: [...changed], promptContext: stagedPromptContext || null,
        baseline: initialWorkspaceBaseline,
      });
      if (gate.ok) {
        if (requirementsTaskRequested(originalRequest)) {
          recordSummaryCheck(metrics.summaryChecks, 'requirements finish check (DELIVERABLES.md, STATUS.md)', 'passed');
        }
        const doneNow = await concludeVerifiedIfDone('once the deterministic finish checks passed');
        if (doneNow) return doneNow;
      }
      if (!gate.ok && finishCheckTries < 1) {
        const allExist = gate.deliverables.length > 0 && gate.deliverables.every((d) =>
          !gate.issues.some((i) => i.file === d && i.code === 'missing-deliverable'));
        const hardIssue = gate.issues.some((i) =>
          ['esm-require', 'syntax-error', 'syntax-timeout', 'json-invalid', 'duplicate-json-key',
            'duplicate-record-id', 'matrix-mismatch', 'script-failed', 'script-timeout', 'stdout-json-invalid', 'proof-format',
            'script-output-mismatch', 'report-mismatch', 'payouts-mismatch'].includes(i.code));
        if (allExist || hardIssue || stepWrote || changed.size > changedBefore) {
          finishCheckTries += 1;
          metrics.finishCheck = { ok: false, issueCount: gate.issues.length, issues: gate.issues.slice(0, 8).map((i) => `${i.file}${i.line ? `:${i.line}` : ''} ${i.message}`) };
          if (!cleanScreen) console.log(C.amber(`  [finish-check] ${gate.issues[0].message}; giving one repair instruction before finish.`));
          messages.push({ role: 'user', content: finishRepairInstruction(gate) });
          stillWorking = true;
          continue;
        }
      }
    }

    // Early verified finish (live 2026-12-23: one-line fix + tests
    // green, then minutes of todo-marking model steps, never
    // finished): the harness verdict ends a narrow fix task now,
    // open todos notwithstanding. Spec deficiencies still block
    // inside concludeVerifiedIfDone.
    if (!agent.isSubagent && !chatIntent.chat && changed.size &&
        (metrics.harnessVerifyPassed || observedCheck === 'passed' || stepWrote || changed.size > changedBefore)) {
      // Edit may have landed via bash, bypassing verify-after-write
      // (multifile bench 2026-12-23: fix at ~2min, then 2min of
      // model steps). The harness runs the tests itself once.
      if (!metrics.harnessVerifyPassed && root && agent.preflightTestCommand &&
          process.env.TERMUX_CODE_NO_VERIFY_AFTER_WRITE !== '1' && !laneBlocked('run_tests', {})) {
        try {
          const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
          const out = spawnSync('sh', ['-c', agent.preflightTestCommand], { cwd: root, encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024, env });
          const vacuous = /tests 0|Ran 0 tests|0 passing/.test(`${out.stdout || ''}${out.stderr || ''}`);
          if (out.status === 0 && !vacuous) {
            metrics.harnessVerifyPassed = true;
            metrics.verification = 'passed';
            recordSummaryCheck(metrics.summaryChecks, agent.preflightTestCommand, 'passed');
            for (const k of coveredPendingChecks(pendingProjectChecks.keys(), agent.preflightTestCommand)) pendingProjectChecks.delete(k);
          }
        } catch { /* best-effort */ }
      }
      const suspect = suspectChangedFiles(changed, originalRequest);
      const decision = suspect.length ? { finish: false, reason: `suspect changed files need self-check: ${suspect.join(', ')}` } : earlyFinishDecision({
        prompt: originalRequest, harnessVerifyPassed: Boolean(metrics.harnessVerifyPassed || observedCheck === 'passed'),
        changedSize: changed.size, blocked: progress.blocked,
        outputFile: progress.outputFile, pendingChecks: pendingProjectChecks.size + incompleteLocalChecks.size,
      });
      if (decision.finish) {
        const doneNow = await concludeVerifiedIfDone('the harness re-ran the tests after the edit and they pass', { allowOpenTodos: true, trustHarnessVerify: true });
        if (doneNow) return doneNow;
        metrics.harnessVerifyPassed = false; // gate said not done; do not retry every step
      }
    }

    // A section refused twice after the first forward action is a loop, not
    // progress: fail this step now and move to the next pending step.
    if (sectionRefusalRepeat && stagedPromptContext?.phases?.length) {
      const stepFailure = await failCurrentStagedPhase({
        reason: 'section read was refused repeatedly after the next action was given',
        toolResults: stepToolResults,
        stopReason: 'repeated_failures',
      });
      if (stepFailure.handled && stepFailure.moved) { stillWorking = true; continue; }
      if (stepFailure.handled) {
        await reportTaskCheckpoint('repeated_failures');
        return null;
      }
    }

    // Error-streak guard: steps that never did any work are not progress.
    // Warn once at three, stop at six — a model debugging real failures
    // still gets room, but a loop of refusals can never burn the whole
    // step budget again (live 2026-12-02: 24 steps of task refusals and
    // calls to a nonexistent todo tool, killed after 1234s). For a staged
    // build, repeated_failures fails the current step and moves to the next
    // one; the whole run ends only when every remaining step has failed.
    const errPhaseId = String(stagedPromptContext?.focusPhaseId || '');
    if (stagedPromptContext?.phases?.length && agent._stagedErrorPhase !== errPhaseId) {
      errorStreak = 0;
      errorWarned = false;
      agent._stagedErrorPhase = errPhaseId;
    }
    if (stepAllNoWork && changed.size === changedBefore) errorStreak += 1;
    else errorStreak = 0;
    agent._stagedErrorStreak = errorStreak;
    agent._stagedErrorWarned = errorWarned;
    if (errorStreak >= 3) {
      if (!errorWarned) {
        errorWarned = true;
        errorStreak = 0;
        agent._stagedErrorStreak = 0;
        agent._stagedErrorWarned = true;
        if (!cleanScreen) console.log(C.amber('  [workflow] The last 3 steps all failed without doing any work; asking the model to change approach.'));
        messages.push({ role: 'user', content: ERROR_STREAK_NUDGE + artifactDoneNote() });
        stillWorking = true;
        continue;
      }
      const verified = await concludeVerifiedIfDone('instead of stopping on repeated failures');
      if (verified) return verified;
      const lastBad = [...stepToolResults].reverse().find((r) => !r.ok) || stepToolResults[stepToolResults.length - 1];
      const failureReason = `three or more steps failed without any work (error streak)${lastBad ? `; last ${lastBad.tool} result: ${String(lastBad.result).replace(/\s+/g, ' ').slice(0, 280)}` : ''}`;
      const stepFailure = await failCurrentStagedPhase({ reason: failureReason, toolResults: stepToolResults, stopReason: 'repeated_failures' });
      if (stepFailure.handled && stepFailure.moved) { stillWorking = true; continue; }
      if (stepFailure.handled) {
        await reportTaskCheckpoint('repeated_failures');
        return null;
      }
      if (!cleanScreen) console.log(C.red('  [workflow] Still failing without doing any work after a warning. Stopping so you can look.'));
      metrics.stopReason = 'repeated_failures';
      await reportTaskCheckpoint('repeated_failures');
      return null;
    }

    // The reply was cut off at the token limit AND carried tool calls: the last
    // one may have been written half-way (a long write_file). The calls above
    // ran as given; tell the model to check and finish rather than assume.
    if (reply.truncated && truncations < 3) {
      truncations += 1;
      messages.push({ role: 'user', content: truncatedResumeNudge(Object.values(metrics.fileLines || {}), adaptChunk({ truncated: true }).chunk) });
    }

    // Loop detector: the same call batch repeated with no file change
    // since is not progress, even with prose-only steps interleaved
    // (live 2026-12-16: the identical invented-tool batch at step 1
    // and step 4, prose in between, never tripped the old
    // three-in-a-row check). Second occurrence warns and escalates
    // the route — a weak rung repeating itself needs a stronger one,
    // not another identical ask; third stops instead of burning the
    // rest of the budget.
    const sig = reply.toolCalls.map((c) => `${c.name}:${JSON.stringify(c.args ?? {})}`).join('|');
    // Polling a long-running scan with the same status call is legitimate.
    const polling = reply.toolCalls.some((c) => c.name === 'recon_anything');
    // Only no-work batches count: a repeated read or check is owned
    // by the post-check, repeated-failure and no-write guards, which
    // have better endings (verified finish) than a loop stop.
    const repeatCount = sig && !polling && stepAllNoWork
      ? recentCalls.slice(-6).filter((r) => r.sig === sig && r.changedSize === changed.size).length + 1
      : 0;
    if (stepAllNoWork) recentCalls.push({ sig: polling ? `poll:${recentCalls.length}` : sig, changedSize: changed.size });
    if (repeatCount >= 3) {
      if (promptRedirectPending && !promptRedirectGraceUsed) {
        // The held section-read note needs one model step to land; stopping
        // on the same repeat before the model sees it kills the redirect.
        promptRedirectGraceUsed = true;
        recentCalls.length = 0;
        if (!cleanScreen) console.log(C.amber('  [prompt-guard] Giving the model one step to write the current deliverable.'));
        messages.push({ role: 'user', content: `${promptRedirectPending}\nWrite the current deliverable now with write_file; do not call read_spec_section again.` });
      } else {
        const verified = await concludeVerifiedIfDone('instead of stopping on a repeated call');
        if (verified) return verified;
        const stepFailure = await failCurrentStagedPhase({
          reason: 'the model repeated the same tool call with no file change (repeated_tool_call)',
          toolResults: stepToolResults,
          stopReason: 'repeated_tool_call',
        });
        if (stepFailure.handled && stepFailure.moved) { stillWorking = true; continue; }
        if (stepFailure.handled) {
          await reportTaskCheckpoint(metrics.stopReason || 'repeated_tool_call');
          return null;
        }
        if (!cleanScreen) console.log(C.red('  [workflow] Still repeating the same call after a warning. Stopping so you can look.'));
        metrics.stopReason = 'repeated_tool_call';
        await reportTaskCheckpoint('repeated_tool_call');
        return null;
      }
    }
    if (repeatCount === 2) {
      loopWarned = true;
      agent.escalateRoute?.();
      if (!cleanScreen) console.log(C.amber('  [workflow] Same tool call batch repeated with nothing changed; escalating the route and telling the model to change approach.'));
      messages.push({ role: 'user', content: LOOP_NUDGE + artifactDoneNote() });
    }

    // Research hard cap: notes at 6 and 10 research turns, then an
    // honest incomplete stop instead of gathering forever. The
    // checkpoint keeps the task resumable.
    if (researchHardCapReached({
      researchTurns: progress.researchTurns ?? 0,
      researchWrites: progress.researchWrites ?? 0,
      coding: progress.coding,
      recon: progress.recon,
      outputFile: progress.outputFile,
    })) {
      const note = `Turn incomplete: ${progress.researchTurns} research calls with no file written. The deliverable was never started, so nothing is verified.`;
      if (!cleanScreen) console.log(C.amber('  [research] ' + note));
      metrics.stopReason = 'research_without_writing';
      await reportTaskCheckpoint('research_without_writing');
      if (agent.checkpoint) await agent.checkpoint();
      return null;
    }

    // Research deliverable cap (live 2026-12-17): the model wrote a
    // wrong research.md early, so the no-write cap above never fired,
    // then searched/refetched for 25 minutes without claiming finish,
    // so the research gate never judged accuracy. At the cap the gate
    // judges the file as-is right now: verified concludes, anything
    // else ends honest incomplete with the gate issues named. No more
    // gathering either way.
    if (root && researchDeliverableCapReached({
      researchTurns: progress.researchTurns ?? 0,
      researchDeliverable: researchTaskNow(),
      researchVerified: metrics.researchVerified,
    })) {
      const check = await checkOutputCitations(root, progress.outputFile, flow);
      const fetched = flow.fetchedSources?.length ? flow.fetchedSources
        : (flow.fetchedUrls || []).map((url) => ({ url, text: '' }));
      const analysis = check && typeof check.text === 'string' && check.text.trim()
        ? analyzeResearch(check.text, { fetched }) : null;
      let capFinishGate = null;
      if (check?.ok && analysis?.ok && researchOnlyNow()) {
        capFinishGate = await checkFinishDeliverables(root, originalRequest, {
          changed: [...changed], promptContext: stagedPromptContext || null,
          baseline: initialWorkspaceBaseline,
        });
        metrics.finishCheck = { ok: capFinishGate.ok, deliverables: capFinishGate.deliverables, checkedFiles: capFinishGate.checkedFiles, issueCount: capFinishGate.issues.length };
        if (capFinishGate.ok) {
          progress.outputWritten = true;
          metrics.researchVerified = true;
          recordSummaryCheck(metrics.summaryChecks, 'research gate against fetched sources', 'passed');
          recordStageEvidence(flow, { kind: 'checked', value: { command: 'research gate against fetched sources', status: 'passed' } });
          if (agent.verbose) console.log(C.dim(`  [research-gate] ${progress.outputFile} verified against fetched sources (research cap ${RESEARCH_DELIVERABLE_CAP_TURNS} reached, judged as-is).`));
          metrics.verification = 'passed';
          metrics.stopReason = 'verified_answer';
          observedCheck = 'passed';
          observedCheckCommand = 'research gate against fetched sources';
          metrics.observedCheck = 'passed';
          delete metrics.unverified;
          const open = openTodoGate();
          if (open) metrics.verifiedWithOpenTodos = open.open.length;
          const text = `Done. ${progress.outputFile} verified against the fetched sources.`;
          printAnswer(text);
          return text;
        }
      }
      const issues = [
        ...(analysis && !analysis.ok ? analysis.issues.map((i) => i.detail) : []),
        ...(capFinishGate && !capFinishGate.ok ? capFinishGate.issues.slice(0, 8).map((i) => i.message) : []),
      ];
      const uncited = !check?.ok;
      const note = `Turn incomplete: research cap reached (${progress.researchTurns} research calls) and ${progress.outputFile} is not verified${issues.length ? ` (${issues.join('; ')})` : uncited ? ' (does not cite enough independent fetched domains)' : ''}. Stopping instead of gathering forever.`;
      if (!cleanScreen) console.log(C.amber('  [research-gate] ' + note));
      metrics.stopReason = capFinishGate && !capFinishGate.ok ? 'finish_check_failed' : uncited && !issues.length ? 'output_file_uncited' : 'research_unverified';
      metrics.remainingDeliverables = [
        ...issues,
        ...(capFinishGate && !capFinishGate.ok ? [] : [`${progress.outputFile} must cite only fetched URLs verbatim and match their facts: ${(flow.fetchedUrls || []).join(', ') || 'none fetched yet — fetch sources first'}`]),
      ];
      await reportTaskCheckpoint(metrics.stopReason);
      if (agent.checkpoint) await agent.checkpoint();
      return null;
    }

    // Repeated identical failing check, no edit between runs: nudge
    // once, then stop with the blocker named instead of grinding.
    const failureDecision = repeatedFailureDecision({ count: failureRepeat?.count ?? 0, nudged: failureRepeatNudged });
    if (failureDecision === 'stop') {
      const note = `Turn incomplete: the same check failed identically ${failureRepeat.count} times with no edit between runs. Stopping so the blocker can be looked at.`;
      if (!cleanScreen) console.log(C.red('  [verify] ' + note));
      metrics.verification = 'failed';
      metrics.stopReason = 'verification_failed';
      await reportTaskCheckpoint('verification_failed');
      if (agent.checkpoint) await agent.checkpoint();
      return null;
    }
    if (failureDecision === 'nudge') {
      failureRepeatNudged = true;
      // Floundering escalation: the next provider call prefers the
      // strongest rungs instead of letting the same rung grind.
      agent.escalateRoute?.();
      if (!cleanScreen) console.log(C.amber(`  [verify] Same check failed identically ${failureRepeat.count} times with no edit between runs; asking for a strategy switch or the blocker.`));
      messages.push({ role: 'user', content: strategySwitchNote(failureRepeat.count) });
      stillWorking = true;
      continue;
    }

    // Big-build module step ceiling (case 11: step 1 of the plan
    // for 19m46s, one stall switch, 177 lines total). Twelve steps
    // on one unfinished module switches route, checkpoints the
    // partial module (salvage: it stays on disk, recorded), and
    // redirects to syntax-check + test + append or move on. A
    // second ceiling on the same module marks it salvaged so the
    // order gate lets the build proceed instead of dying there.
    if (bigPlan?.modules.length >= 2 && (bigPlan.modules.length >= 3 || bigPlan.minLines) && root) {
      const state = bigState();
      const current = state?.current;
      if (current) {
        if (bigModuleSteps.path !== current.path) {
          bigModuleSteps = { path: current.path, count: 0, ceilings: 0 };
        }
        bigModuleSteps.count += 1;
        metrics.bigBuildProgress = bigBuildProgressLine(state);
        metrics.remainingDeliverables = [
          `${bigBuildProgressLine(state)}; next: finish ${current.path}` +
          `${current.test ? ` and ${current.test}` : ''}, then ${bigPlan.order.join(' -> ')}`,
        ];
        // The big-build line is current only while a module is open; clear a
        // stale one once every module has landed so self-review does not
        // keep reporting finished files as missing.
        if (bigModuleSteps.count >= moduleStepBudget(current)) {
          bigModuleSteps.count = 0;
          bigModuleSteps.ceilings += 1;
          agent.escalateRoute?.();
          await saveTaskCheckpoint('module_progress');
          const salvage = bigModuleSteps.ceilings >= 2;
          if (salvage) bigSalvaged.add(current.path);
          console.log(C.amber(
            `  [big-build] Module ceiling: ${moduleStepBudget(current)} steps on ${current.path} ` +
            `(${current.lines}${current.minLines ? `/${current.minLines}` : ''} lines). Route switched, partial module checkpointed` +
            `${salvage ? '; module salvaged as-is, moving to the next module' : ''}.`));
          messages.push({ role: 'user', content:
            `[Big build] Module step ceiling reached on ${current.path} (${current.lines}` +
            `${current.minLines ? `/${current.minLines}` : ''} lines${current.test && !current.testPresent ? `, test ${current.test} missing` : ''}). ` +
            'The route has been switched and the partial module is checkpointed on disk — do not restart it. ' +
            (salvage
              ? 'Salvage it as-is: syntax-check it, write/run its test if missing, then move to the next module in the build order. README stays last.'
              : 'Salvage the partial module: syntax-check it now, fix any syntax error, append the missing implementation in chunks, write and run its test, then move on. README stays last.') });
        }
      } else if ((metrics.remainingDeliverables || []).some((d) => /^\[big-build\]/.test(String(d)))) {
        // All modules landed: drop the stale big-build gap so self-review
        // and auto-continue target the real remaining check, not finished files.
        delete metrics.remainingDeliverables;
      }
    }

    // Finish conclusion from observed facts (live battery
    // 2026-12-18 cases 3 and 6): spec deliverables present + a
    // passing check after the last edit = done, concluded now —
    // not after the model claims finish, ticks todos, or survives
    // another quality/verify nudge round. Case 3's tests passed and
    // the model kept rewriting files until the 900s timeout; case
    // 6's output.txt was done and read back early, then verify
    // nudges and auto-continue looped it to 600s. Unticked todos do
    // not block: the passing check plus clean spec outranks the
    // bookkeeping, and the unticked count is recorded. A syntax-only
    // pass does not conclude here; the finish gates own that. For a
    // content deliverable with no test command (output.txt), the
    // readback of the pinned content is the check.
    if (root && !chatIntent.chat && !progress.blocked && !researchTaskNow() &&
        anchor.deliverables.length && changed.size &&
        !pendingProjectChecks.size &&
        anchor.deliverables.every((f) => existsSync(path.join(root, f)))) {
      const testLikePassed = (observedCheck === 'passed' || metrics.verification === 'passed' ||
          Boolean(metrics.focusedCheckPassed)) &&
        (metrics.summaryChecks || []).some((c) => c.status === 'passed' &&
          !/^(?:syntax check|node --check|sh -n|bash -n|python -m py_compile)\b/.test(c.command));
      let readbackCheck = null;
      if (!testLikePassed) {
        const pinned = pinnedContentStrings(originalRequest);
        const readDeliverable = anchor.deliverables.find((f) => readbackFiles.has(f));
        if (pinned.length && readDeliverable) {
          try {
            const content = await fs.readFile(path.join(root, readDeliverable), 'utf8');
            if (pinned.every((value) => content.includes(value))) {
              readbackCheck = `read back ${readDeliverable} (pinned content present)`;
            }
          } catch { /* unreadable: no conclusion */ }
        }
      }
      if (testLikePassed || readbackCheck) {
        const deficiencies = await currentSpecDeficiencies();
        // Simulation markers / guessed integration still block a
        // verified claim; those finish gates own the repair nudges.
        let gateBlocked = deficiencies.length > 0;
        if (!gateBlocked && agent.qualityGates && !simulationRequested(originalRequest)) {
          gateBlocked = (await scanChangedFilesForSimulation(root, [...changed])).length > 0;
        }
        if (!gateBlocked && metrics.focusedCheckPassed &&
            observedCheck !== 'passed' && metrics.verification !== 'passed') {
          // Focused sole-test-file pass + every deliverable present
          // + clean spec is whole-project evidence (case 3 shape).
          if (await focusedIsWholeProject(root, metrics.focusedCheckPassed)) {
            observedCheck = 'passed';
            observedCheckCommand = metrics.focusedCheckPassed;
            metrics.observedCheck = 'passed';
            metrics.verification = 'passed';
            incompleteLocalChecks.delete(metrics.focusedCheckPassed);
          } else {
            gateBlocked = true;
          }
        }
        if (!gateBlocked) {
          if (readbackCheck) {
            observedCheck = 'passed';
            observedCheckCommand = readbackCheck;
            metrics.observedCheck = 'passed';
            metrics.verification = 'passed';
            recordSummaryCheck(metrics.summaryChecks, readbackCheck, 'passed');
          }
          const summary = await concludeVerifiedIfDone(
            '— deliverables present and the check passed, no more steps needed',
            { allowOpenTodos: true });
          if (summary) {
            const open = openTodoGate();
            if (open) metrics.verifiedWithOpenTodos = open.open.length;
            return summary;
          }
        }
      }
    }

    // Unknown-tool repeat hard stop (case 7: unknown tool 'work'
    // twice, then the external timeout). One correction is room to
    // recover; the second invented tool ends the turn plainly with
    // the report, and auto-continue does not resurrect it.
    if (unknownToolCalls >= 2 && !stepWrote) {
      const verified = await concludeVerifiedIfDone('instead of stopping on unknown tools', { allowOpenTodos: true });
      if (verified) return verified;
      const stepFailure = await failCurrentStagedPhase({
        reason: 'the model kept calling tools that do not exist (repeated_tool_call)',
        toolResults: stepToolResults,
        stopReason: 'repeated_tool_call',
      });
      if (stepFailure.handled && stepFailure.moved) { stillWorking = true; continue; }
      if (stepFailure.handled) {
        await reportTaskCheckpoint('repeated_tool_call');
        return null;
      }
      const note = 'Turn incomplete: the model kept calling tools that do not exist, so nothing ran for those calls. Stopping instead of repeating them.';
      if (!cleanScreen) console.log(C.red('  [tools] ' + note));
      metrics.stopReason = 'repeated_tool_call';
      metrics.blockedReason = 'the model kept calling tools that do not exist';
      noteUnverified(observedCheckCommand || agent.verify?.command || 'project check',
        'the model repeated unknown-tool calls and the task did not finish',
        'resume from the checkpoint');
      await reportTaskCheckpoint('repeated_tool_call');
      if (agent.checkpoint) await agent.checkpoint();
      return null;
    }

    // Bounded failing check (case 7 impossible assertion): varied
    // failing commands with repair writes between them evaded the
    // identical-failure guard and thrashed to the external timeout.
    // Four failing check runs with repair writes after the first —
    // or three when the assertion is protected, so no edit can make
    // it pass honestly — ends honest incomplete with the exact
    // check named. Continue resumes with a fresh budget.
    const deliverablesPresent = !anchor.deliverables.length ||
      (root && anchor.deliverables.every((f) => existsSync(path.join(root, f))));
    if (deliverablesPresent && changed.size && writesAfterFirstFailure >= 1 &&
        (failingCheckRuns >= 4 || (failingCheckRuns >= 3 && testsProtected(originalRequest)))) {
      const check = observedCheckCommand || agent.verify?.command || 'the project check';
      const note = `Turn incomplete: the check kept failing after ${failingCheckRuns} runs and ${writesAfterFirstFailure} repair write(s) (${check}). Stopping honestly instead of repairing forever; the deliverables are on disk and the checkpoint is kept.`;
      if (!cleanScreen) console.log(C.red('  [verify] ' + note));
      metrics.verification = 'failed';
      metrics.stopReason = 'verification_failed';
      metrics.blockedReason = `the check kept failing after bounded repair attempts (${check})`;
      metrics.verifyBlocker = {
        check,
        reason: `it failed ${failingCheckRuns} times with repair writes between runs, so the turn stopped instead of looping`,
        next: `fix what it reports, then rerun: ${check}`,
      };
      noteUnverified(check,
        `the check failed ${failingCheckRuns} times with repair writes between runs; no passing rerun followed`,
        `fix the failure, then rerun ${check}`);
      await reportTaskCheckpoint('verification_failed');
      if (agent.checkpoint) await agent.checkpoint();
      return null;
    }

    // Post-check non-progress streak: a check has passed and the model
    // keeps taking steps that change nothing instead of finishing.
    // Live 2026-12-10 the T7 run passed its tests, then re-read files
    // six times and theorized about a counter reset until the 1500s
    // budget died. Any no-change step counts now (re-running the
    // passing check and ticking todos used to reset the streak);
    // a write resets it. Nudge once at three, finish as verified at
    // five, unless todo parts are still open: then escalate once and
    // stop incomplete rather than claiming parts that were dropped.
    // The summary is built from observed facts only (changed files,
    // the passing check), never from model claims.
    postCheckStreak = checkPassedBeforeStep && !stepWrote && changed.size > 0 &&
      !progress.blocked && observedCheck !== 'failed'
      ? postCheckStreak + 1 : 0;
    const postCheck = postCheckDecision({
      streak: postCheckStreak,
      nudged: doneNudged,
      escalated: doneEscalated,
      todosOpen: Boolean(openTodoGate()),
    });
    let specNote = '';
    if (postCheck === 'nudge' || postCheck === 'escalate') {
      // Spec deficiencies ride along: a model that never claims
      // finish otherwise dies todos_open with spec gates unfired.
      const contentsByFile = {};
      if (root) for (const f of changed) {
        try { contentsByFile[f] = await fs.readFile(path.join(root, f), 'utf8'); } catch { /* deleted/binary */ }
      }
      const deficiencies = await currentSpecDeficiencies();
      specNote = deficiencies.length
        ? ` Spec gaps still open: ${deficiencies.join('; ')}. Fix these before finishing.`
        : '';
    }
    if (postCheck === 'nudge') {
      doneNudged = true;
      if (!cleanScreen) console.log(C.amber(`  [workflow] A check passed, but the last ${postCheckStreak} steps changed nothing; asking for the final summary.`));
      messages.push({ role: 'user', content: DONE_NUDGE + specNote });
      stillWorking = true;
      continue;
    }
    if (postCheck === 'escalate') {
      doneEscalated = true;
      const open = openTodoGate()?.open ?? [];
      if (!cleanScreen) console.log(C.amber(`  [workflow] A check passed, but ${open.length} todo item(s) are still open and nothing is changing; asking about the remaining parts.`));
      messages.push({ role: 'user', content: '[Done?] A project check passed, but todo_write still has open item(s): ' +
        open.slice(0, 6).map((i) => `"${i.content}"`).join(', ') +
        '. Finish each remaining part now, or tick it completed if the passing check already covers it, or mark it blocked with the concrete reason. Steps that change nothing will end the turn incomplete.' + specNote });
      stillWorking = true;
      continue;
    }
    if (postCheck === 'finish') {
      const summary = await concludeVerifiedIfDone('instead of repeating finished work');
      if (summary) return summary;
      // Verified conclusion refused on open spec gaps: re-anchor with
      // the exact gaps (bounded), then honest incomplete. Without
      // this the streak just grows into a misleading todos_open stop.
      const deficiencies = await currentSpecDeficiencies();
      const lastFilesOnly = deficiencies.length && deficiencies.every((d) => /not written|not updated/.test(d));
      if (deficiencies.length && specFinishNudges < (deficiencies.some((d) => d.startsWith('big build incomplete')) ? 6 : lastFilesOnly ? 3 : 2)) {
        specFinishNudges += 1;
        if (lastFilesOnly && specFinishNudges >= 2) agent.escalateRoute?.();
        messages.push({ role: 'user', content: `[Spec] A check passed, but these spec gaps are still open: ${deficiencies.join('; ')}. ${lastFilesOnly ? 'Your NEXT tool call must write or edit exactly those file(s) with full real content. Do not read, run checks, or summarize first. Then run the checks again and summarize.' : 'Fix exactly these, run the checks again, then summarize.'}` });
        stillWorking = true;
        continue;
      }
      if (deficiencies.length) {
        const note = 'Turn incomplete: spec drift unresolved after two re-anchor nudges.';
        if (!cleanScreen) console.log(C.amber('  [spec] ' + note));
        metrics.stopReason = 'spec_drift_unresolved';
        metrics.remainingDeliverables = deficiencies;
        metrics.verifyBlocker = {
          check: observedCheckCommand || agent.verify?.command || 'the project check',
          reason: `a check passed, but spec gaps remain after two re-anchor nudges: ${deficiencies.join('; ')}`,
          next: 'finish the remaining deliverables above, then rerun the check',
        };
        await reportTaskCheckpoint('spec_drift_unresolved');
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
    }
    if (postCheck === 'stop') {
      const open = openTodoGate()?.open ?? [];
      // Live 2026-12-17 localhost server: /health answered 200
      // {"ok":true}, verification passed, but the model never ticked
      // its 5 todos and the turn died todos_open ("completion was not
      // verified"). The escalation already asked about the remaining
      // parts and nothing changed since; when the spec is clean the
      // passing check outranks the bookkeeping, same as the finish
      // gate. Open spec gaps still stop incomplete below.
      const summary = await concludeVerifiedIfDone('instead of dying on unticked todos', { allowOpenTodos: true });
      if (summary) {
        metrics.verifiedWithOpenTodos = open.length;
        return summary;
      }
      const note = `Turn incomplete: a check passed, but ${open.length} todo item(s) are still open and the last ${postCheckStreak} steps changed nothing.`;
      if (!cleanScreen) console.log(C.amber('  [todos] ' + note));
      metrics.stopReason = 'todos_open';
      noteUnverified(agent.verify?.command || 'project check',
        `${open.length} todo item(s) still open after a passing check: ${open.slice(0, 3).map((t) => t.text || t).join('; ')}`,
        'finish the open items, then the check reruns');
      await reportTaskCheckpoint('todos_open');
      if (agent.checkpoint) await agent.checkpoint();
      return null;
    }

    // Early stem drift: weather.sh written when weather.mjs was
    // named. Nudge the step it appears, not at finish 26 steps
    // later (live 2026-12-16 cd-integration, every run).
    if (changed.size && stemDriftNudges < 3 && spent - lastStemNudgeStep >= 6) {
      const stems = stemDrift(originalRequest, [...changed], { baseDir: stagedPromptContext?.baseDir || '' });
      // Only while the exact named file is still missing: a leftover
      // variant beside a finished deliverable is cleanup, not drift.
      const stemNamed = stagedPromptContext?.deliverables?.length
        ? stagedPromptContext.deliverables
        : creationNamedFiles(originalRequest);
      const namedMissing = stemNamed
        .some((f) => root && !existsSync(path.join(root, f)));
      if (stems.length && namedMissing) {
        stemDriftNudges += 1;
        lastStemNudgeStep = spent;
        if (stemDriftNudges >= 2) agent.escalateRoute?.();
        if (!cleanScreen) console.log(C.amber(`  [spec] Same-stem drift file ${stems.join(', ')}; re-anchoring to the exact named deliverable now (nudge ${stemDriftNudges}/3).`));
        messages.push({ role: 'user', content: `[Spec] You wrote ${stems.join(', ')}, but the task named exact deliverable files and they still do not exist. Stop working on the variant NOW. Your next tool call must write the exact named file(s) with the exact asked-for values, then delete the variant. Do not read, run, or edit the variant again.` });
        stillWorking = true;
        continue;
      }
    }

    // Loop circuit breaker (lib/loop-breaker.mjs, J 2026-12-18
    // stuck-on-loop): fingerprints every step and catches same-call,
    // same-shape, A-B-A-B cycle, workspace-state-repeat and long
    // no-change runs the consecutive-only detector missed, on a
    // bounded ladder: switch strategy with the evidence, skip that
    // approach, then honest stop with checkpoint + full report.
    // A write that returns the workspace to a state it already had
    // (edit/read/edit-back) is not progress here.
    const loopStateKey = [
      [...changed].sort().join(','),
      Object.values(metrics.fileLines || {}).map((f) => `${f.path}:${f.lines}`).sort().join(','),
      observedCheck || '',
    ].join('|');
    const checkNowPassed = observedCheck === 'passed' || metrics.verification === 'passed';
    // A landed write is progress for the call/error breaker; repeated-edit
    // thrash is owned by RepeatedEditGuard (re-plan/hold), so rewriting a
    // file is not misreported as a no-progress loop here.
    const loopStateChanged = loopPrevStateKey !== null && loopPrevStateKey !== loopStateKey;
    const loopProgressed = (stepRelevantWrite && (loopPrevStateKey === null || loopStateChanged))
      || (checkNowPassed && !checkPassedBeforeStep);
    loopPrevStateKey = loopStateKey;
    const loopFirstCall = reply?.toolCalls?.[0];
    const loopLabel = loopFirstCall
      ? `${loopFirstCall.name}${loopFirstCall.args?.path ? ` ${loopFirstCall.args.path}` : ''}`
      : 'the same reply';
    const loopExemptOnly = reply?.toolCalls?.length > 0
      && reply.toolCalls.every((c) => isLoopExemptCall(c.name, c.args));
    // Exempt polling/todo/checkpoint steps are budgeted: past the
    // cap they feed the breaker as an ordinary repeated step
    // instead of polling the whole step budget invisibly.
    const exemptBudget = exemptStepBudget.note({
      exemptOnly: loopExemptOnly,
      progressed: loopProgressed,
      milestone: checkNowPassed && !checkPassedBeforeStep,
    });
    const exemptOverBudget = loopExemptOnly && exemptBudget.over;
    let loopShape = stepSignature(reply?.toolCalls, reply?.text);
    if (stagedPromptContext && reply?.toolCalls?.length === 1) {
      const onlyCall = reply.toolCalls[0];
      const onlyArgs = onlyCall?.args ?? {};
      if (onlyCall?.name === 'read_file' && String(onlyArgs.path ?? '').replace(/^\.\//, '') === stagedPromptContext.path) {
        loopShape = `${loopShape}@${onlyArgs.start_line ?? onlyArgs.startLine ?? ''}-${onlyArgs.end_line ?? onlyArgs.endLine ?? ''}`;
      }
    }
    const loopEditCall = reply?.toolCalls?.find((c) =>
      ['edit_file', 'multi_edit', 'apply_patch', 'write_file', 'append_file'].includes(c?.name));
    const loopEditKey = loopEditCall
      ? `edit:${loopEditCall.name}:${String(loopEditCall.args?.path || loopEditCall.args?.file || '')}`
      : null;
    // Repeated failing checks are owned by the bounded verify/repeat-failure
    // guards; the call/error breaker fingerprints other repeated tool errors.
    const loopErrorKey = lastToolFailure && !['bash', 'run_tests'].includes(lastToolFailure.name) && !checkNowPassed
      ? `${lastToolFailure.name}|${stderrTailOf(lastToolFailure.result || '', { lines: 3 })}`
      : null;
    const loopStep = agent.qualityGates ? loopBreaker.note({
      fingerprint: exemptOverBudget
        ? `exempt-poll:${loopFirstCall?.name || 'poll'}`
        : loopExemptOnly ? null : (sig || stepSignature(reply?.toolCalls, reply?.text)),
      shape: exemptOverBudget ? `exempt-poll:${loopFirstCall?.name || 'poll'}` : loopShape,
      stateKey: loopStateKey,
      errorKey: loopErrorKey,
      editKey: loopEditKey,
      progressed: loopProgressed,
      milestone: checkNowPassed && !checkPassedBeforeStep,
      label: loopErrorKey ? lastToolFailure?.name || loopLabel : loopLabel,
    }) : { loop: false };
    if (loopStep.loop) {
      metrics.loopSwitches = (metrics.loopSwitches || 0) + 1;
      metrics.loopTrips = loopStep.totalTrips;
      workStatus.looping(loopStep.evidence,
        loopStep.action === 'stop' ? 'stopping with a checkpoint'
          : loopStep.action === 'skip' ? 'skipping that approach, trying the next part differently'
            : 'switching strategy and route');
      narration.note(loopPlainLine(loopStep));
      if (!cleanScreen) console.log(C.amber(`  [looping] ${loopPlainLine(loopStep)} (loop ${loopStep.trips} this turn)`));
      if (loopStep.action === 'stop') {
        const verified = await concludeVerifiedIfDone('instead of stopping on a loop');
        if (verified) return verified;
        const sc = await runSelfCheck('').catch(() => null);
        if (sc && !sc.skipped && !sc.ok) console.log(sc.unmetText);
        const note = `Turn incomplete: it kept looping (${loopStep.evidence}) through ${loopStep.trips} strategy switches, so it stopped instead of burning the rest of the budget. Re-plan or ask one clear question, then resume a different way.`;
        if (!cleanScreen) console.log(C.red('  [looping] ' + note));
        metrics.stopReason = 'loop_detected';
        noteUnverified(agent.verify?.command || 'project check',
          `loop detected: ${loopStep.evidence}`,
          'resume with a different approach; the next attempt must not repeat the loop');
        await reportTaskCheckpoint('loop_detected');
        if (agent.checkpoint) await agent.checkpoint();
        return null;
      }
      agent.escalateRoute?.();
      const focusFile = [...changed].slice(-1)[0] || lastTestFailure?.file || '';
      messages.push({ role: 'user', content: loopBreakerNote({
        ...loopStep,
        failingCommand: lastTestFailure?.command || (loopFirstCall?.name === 'bash' || loopFirstCall?.name === 'run_tests'
          ? String(loopFirstCall.args?.command ?? loopFirstCall.name) : ''),
        stderrTail: lastTestFailure?.tail || '',
        focusFile,
      }) + artifactDoneNote() });
      if (agent.checkpoint) await agent.checkpoint();
      stillWorking = true;
      continue;
    }

    // No-write thrash: many tool steps, no file written. A write (tool
    // or shell, seen via the changed set growing) resets the streak;
    // nudge once, escalate the route once, then conclude incomplete
    // with the checkpoint kept instead of grinding to the budget.
    if (stepRelevantWrite) {
      noWriteStreak = 0;
      noWriteNudged = false;
      noWriteEscalated = false;
    } else noWriteStreak += 1;
    const noWrite = agent.qualityGates ? noWriteDecision({
      streak: noWriteStreak,
      nudged: noWriteNudged,
      escalated: noWriteEscalated,
      coding: progress.coding,
      recon: progress.recon,
      outputFile: progress.outputFile,
      blocked: progress.blocked,
    }) : null;
    if (noWrite === 'stop') {
      const verified = await concludeVerifiedIfDone('instead of stopping on a no-write streak');
      if (verified) return verified;
      const note = `Turn incomplete: ${noWriteStreak} steps since the last file write, so the deliverable never landed. Stopping so the task can be resumed from the checkpoint.`;
      if (!cleanScreen) console.log(C.amber('  [workflow] ' + note));
      metrics.stopReason = 'steps_without_writing';
      noteUnverified(agent.verify?.command || 'project check',
        `${noWriteStreak} steps since the last file write; the deliverable never landed`,
        'write the deliverable, then rerun the check');
      await reportTaskCheckpoint('steps_without_writing');
      if (agent.checkpoint) await agent.checkpoint();
      return null;
    }
    if (noWrite === 'escalate') {
      noWriteEscalated = true;
      agent.escalateRoute?.();
      if (!cleanScreen) console.log(C.amber(`  [workflow] ${noWriteStreak} steps since the last file write; escalating the route and demanding the edit.`));
      messages.push({ role: 'user', content: noWriteNote({ streak: noWriteStreak, escalated: true, changedSize: changed.size }) + artifactDoneNote() });
      stillWorking = true;
      continue;
    }
    if (noWrite === 'nudge') {
      noWriteNudged = true;
      if (!cleanScreen) console.log(C.amber(`  [workflow] ${noWriteStreak} steps since the last file write; asking for the edit instead of more exploring.`));
      messages.push({ role: 'user', content: noWriteNote({ streak: noWriteStreak, changedSize: changed.size }) + artifactDoneNote() });
      stillWorking = true;
      continue;
    }

    // Task-drift guard (lib/task-drift.mjs): a step that served no
    // named deliverable is side work. One is flagged and recorded;
    // two in a row re-anchor to the next unfinished deliverable,
    // and repeated drift escalates the route like thrash does.
    // Side work is recorded in metrics for the full report either way.
    const existsNow = anchor.deliverables.filter((f) => root && existsSync(path.join(root, f)));
    const drift = driftStep({
      calls: reply.toolCalls,
      anchor,
      changedFiles: [...changed],
      researchSteps: progress.researchTurns ?? 0,
      root,
      existsNow,
      baselineExists: [...baselineExists],
      missingAtStart: prevMissing,
      ineffectiveCalls: stepIneffectiveCalls,
      heldCalls: new Set(heldResults.keys()),
      knownFiles: [...driftKnownFiles],
    });
    // Read-laundering closed: a read earns known-file credit only
    // for LATER steps, only if it succeeded, and only for files
    // not created/changed this turn. Same-batch read+write of a
    // side file no longer serves.
    for (const c of reply.toolCalls || []) {
      if (stepIneffectiveCalls.has(c) || heldResults.has(c)) continue;
      if (['read_file', 'read_range', 'read_files', 'outline', 'file_info'].includes(c.name)) {
        const readPaths = [];
        for (const k of ['path', 'file', 'file_path', 'filepath']) if (c.args?.[k]) readPaths.push(String(c.args[k]));
        for (const f of c.args?.files ?? c.args?.paths ?? []) readPaths.push(String(f?.path ?? f));
        for (const rp of readPaths) {
          const clean = rp.replace(/^\.\//, '');
          if (!changed.has(clean)) driftKnownFiles.add(clean);
        }
      }
    }
    prevMissing = drift.missingNow ?? anchor.deliverables.filter((f) => !(existsNow.includes(f) && (changed.has(f) || (baselineExists.has(f) && !(anchor.updateDeliverables ?? []).includes(f)))));
    const todoOnly = reply.toolCalls.length > 0 &&
      reply.toolCalls.every((c) => c.name === 'todo_write' || c.name === 'todo');
    if (todoOnly && !drift.served) {
      todoChurn += 1;
      metrics.drift.todoChurn = todoChurn;
      if (todoChurn >= 3) {
        todoChurn = 0;
        // Todo-churn re-anchors share the DriftBudget per-task cap;
        // past it drift stays flagged/escalated, no note loop.
        if (driftBudget.tryReanchor()) {
          metrics.drift.reanchors += 1;
          const missing = anchor.deliverables.filter((f) => !changed.has(f));
          messages.push({ role: 'user', content: driftNote({ anchor, missing, sideWork: [{ what: 'todo churn' }] }) });
        } else {
          metrics.drift.escalated = true;
        }
        // No continue: module-ceiling / loop guards below still own
        // this step; churn note rides along.
      }
    } else if (drift.served) todoChurn = 0;
    const budgetHit = driftBudget.note({
      drift: drift.drift,
      served: drift.served && !drift.drift,
      hasOpenDeliverable: prevMissing.length > 0,
      hasGoal: Boolean(anchor.goal),
      count: drift.drift ? Math.max(1, drift.sideWork.length) : Math.max(1, drift.neutralCount || 1),
    });
    metrics.drift.total = driftBudget.total;
    metrics.drift.neutralStreak = driftBudget.neutralStreak;
    if (driftBudget.escalated) metrics.drift.escalated = true;
    if (drift.drift) {
      metrics.drift.sideWork.push(...drift.sideWork);
      for (const w of drift.sideWork) recordReportSideWork(metrics.reportSideWork, w.what, w.why);
    }
    if (budgetHit) {
      metrics.drift.reanchors += 1;
      if (metrics.drift.reanchors >= 2) agent.escalateRoute?.();
      const missing = anchor.deliverables.filter((f) => !changed.has(f));
      if (budgetHit === 'drift') {
        narration.note(`Back to your task: ${anchor.goal}`);
        if (!cleanScreen) console.log(C.amber(`  [task] Drift capped: back to your task — next deliverable ${missing[0] || 'the check'}.`));
        messages.push({ role: 'user', content: driftNote({ anchor, missing, sideWork: drift.sideWork }) });
        stillWorking = true;
        continue;
      }
      messages.push({ role: 'user', content: driftNote({ anchor, missing, sideWork: [{ what: 'neutral steps with no deliverable progress' }] }) });
    }
      stillWorking = true;
    }

    // Work was still in flight when the window ran out: keep going. Two
    // extensions is the ceiling, so a looping model still stops.
    if (stillWorking && window < maxContinuations) {
              if (agent.verbose) console.log(C.dim(`  [deep] ${spent} execution steps used and the task is still open — continuing.`));
      const pending = messages.at(-1);
      if (!(localAdaptiveWork && pending?.role === 'user' && pending.content?.startsWith?.('[Task completion check] '))) {
        messages.push({ role: 'user', content: DEEP_CONTINUE });
      }
      continue;
    }
    break;
  }
  // A step budget that dies after the work verified is a natural
  // stop, not an incomplete task.
  const verifiedAtBudget = await concludeVerifiedIfDone('instead of stopping on the step budget');
  if (verifiedAtBudget) return verifiedAtBudget;
  metrics.stopReason = 'step_budget';
  noteUnverified(agent.verify?.command || 'project check',
    `model-step budget reached (${spent}/${budget}) before the task finished` +
      (anchor.deliverables.filter((f) => !changed.has(f)).length
        ? `; still open: ${anchor.deliverables.filter((f) => !changed.has(f)).join(', ')}` : ''),
    'resume from the checkpoint; the check runs before finishing');
  // Say plainly when the budget died with nothing done: a coding turn
  // that ran no tools and changed no files is a failed turn, not a
  // half-finished one.
  const noWorkNote = progress.coding && !changed.size && metrics.toolResults === 0
    ? ' The model made no changes and ran no tools.'
    : '';
  console.log('\n' + C.red(`Task incomplete: model-step budget reached (${spent}/${budget}); ${metrics.toolResults} tool results recorded. Checkpoint saved; the task continues automatically or /resume picks it up.${noWorkNote}`));
  await reportTaskCheckpoint('step_budget');
  if (agent.checkpoint) {
    try { await agent.checkpoint(); }
    catch { if (!cleanScreen) console.log(C.amber('  [session] Checkpoint failed; recent progress may not be saved.')); }
  }
  return null;
}

/**
 * One user turn, with durable recovery around it. A turn that stops early
 * leaves a checkpoint in the workspace; the next turn in the same
 * session reads it back instead of restarting from nothing. A resumed
 * coding task clears its checkpoint only after verification in this turn;
 * ordinary read-only answers keep the existing completion behavior.
 *
 * The note goes in before the newest user message so the turn's own request
 * detection still sees the real prompt, and once per request so a retried
 * turn does not repeat it.
 */
// Only a genuinely concluded run clears its checkpoint. An unverified
// or declined-check ending keeps it: "continue" must resume exactly
// there and run the check, not start over (2026-12-17).
const CONCLUDED = new Set(['model_answer', 'verified_answer']);

export async function turn(model, messages, rl, root, completeFn, gateway = {}, agent = {}) {
  // Snag dedupe is per task, not per session: a deduper kept on the
  // agent forever silenced the same failure in every later turn and,
  // after 8 distinct snags in a session, silenced snags entirely.
  // Fresh here; auto-continue slices of this task share it via agent.
  // Autopilot cycles share one budget object: snag/drift/loop
  // counters must not reset per cycle (cap farming across cycles).
  if (agent.sharedBudget) {
    agent._snagDeduper = agent.sharedBudget.snagDeduper ||= createNarrationDeduper();
  } else {
    agent._snagDeduper = createNarrationDeduper();
    agent.narrationController?.resetNoteBudget?.();
  }
  const sessionId = agent.sessionId ?? null;
  // Deferred MCP tool loading: inject the short per-server index (no full
  // schemas) into the system prompt; search_tools loads chosen schemas.
  if (Array.isArray(agent.mcpServers) && agent.mcpServers.length) {
    const sysIdx = messages.findIndex((m) => m?.role === 'system');
    if (sysIdx >= 0) messages[sysIdx] = { ...messages[sysIdx], content: applyMcpToolIndex(messages[sysIdx].content, agent.mcpServers) };
  }
  let resumedCheckpoint = null;
  let parkedOtherTask = false;
  let parkedPromptHash = null;
  let adoptedFromSessionId = null;
  // Sub-agents leave checkpoints alone. A stateless one-shot reads only
  // its own 'unsaved' record (sessionId null): it never touches another
  // session's checkpoint, and checkpointRelates still guards the resume,
  // clearing a stale record when the new prompt is about other work
  // (live 2026-12-10: a stateless debug probe died on provider failure
  // after edits and a failed check, with no checkpoint to resume from).
  if (root && !agent.isSubagent) {
    let recovered = await readTaskCheckpoint(root, sessionId);
    // Parked-task adoption: the session file may hold a different
    // task while this prompt continues a parked one (relocated to
    // its hash slot on overwrite). Scan open checkpoints whenever
    // the session record does not relate, not only when it is absent.
    if (recovered && !agent.statelessOneShot) {
      let lastUserText1 = '';
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'user' && typeof messages[i].content === 'string') { lastUserText1 = messages[i].content; break; }
      }
      if (!checkpointRelates(recovered, lastUserText1, { strict: Boolean(recovered.sessionId && recovered.sessionId !== sessionId) })) {
        const open = await listOpenCheckpoints(root).catch(() => []);
        const parkedMatch = open.find((r) => r.promptHash !== recovered.promptHash
          && checkpointRelates(r, lastUserText1, { strict: r.sessionId !== sessionId }));
        if (parkedMatch) { parkedPromptHash = recovered.promptHash || null; recovered = parkedMatch; parkedOtherTask = true; }
      }
    }
    if (!recovered && !agent.statelessOneShot) {
      // Relaunch orphan fix: the killed session's checkpoint is keyed
      // by ITS session id; a fresh relaunch mints a new one and used
      // to find nothing. Scan the workspace's open checkpoints and
      // adopt the newest that this prompt continues (or a bare
      // continue / same-prompt resend).
      const open = await listOpenCheckpoints(root).catch(() => []);
      let lastUserText0 = '';
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'user' && typeof messages[i].content === 'string') { lastUserText0 = messages[i].content; break; }
      }
      recovered = open.find((r) => checkpointRelates(r, lastUserText0, { strict: r.sessionId !== sessionId })) || null;
    }
    if (recovered) {
      // Only resume when this turn is about the checkpoint's task: a fresh
      // one-shot in the same workspace must not inherit the last run's job.
      let lastUserText = '';
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'user' && typeof messages[i].content === 'string') { lastUserText = messages[i].content; break; }
      }
      if (checkpointRelates(recovered, lastUserText, { strict: Boolean(recovered.sessionId && recovered.sessionId !== sessionId) })) {
        resumedCheckpoint = recovered;
        if (recovered.sessionId !== sessionId) {
          adoptedFromSessionId = recovered.sessionId ?? null;
          // Lineage transfer now, not at conclusion: copy the adopted
          // record under this session, then clear the orphan. Before,
          // a mid-turn checkpoint under the new session left the old
          // orphan open too, and a later relaunch could resurrect the
          // stale copy (older jobs/partial) over the newer one. Kill
          // between copy and clear still leaves both, newest wins by
          // updated stamp in listOpenCheckpoints order.
          try {
            const moved = await writeTaskCheckpoint(root, { ...recovered, sessionId, updated: new Date().toISOString() });
            if (moved) { await clearTaskCheckpoint(root, adoptedFromSessionId); adoptedFromSessionId = null; }
          } catch { /* orphan kept; conclusion clear still applies */ }
        }
        if (isSameTaskPrompt(recovered.prompt, lastUserText)) {
          const progress = checkpointProgressLine(recovered);
          console.log(C.amber(`  [task] Same prompt recognized; continuing the existing task${progress ? ` (${progress})` : ''}, not restarting from zero.`));
        }
        if (!cleanScreenEnabled(agent)) console.log(C.amber('  [recovery] ' + recoveryNotice(recovered)));
        // Show the recorded plan, not just a note: the user should see which
        // steps are still open before the model starts working again.
        if (recovered.plan?.length) {
          console.log(box(planLines(recovered.plan), { title: 'resuming plan', colour: C.sky }));
        }
        // Fingerprint verdict for a call in flight at the kill
        // (audit 467): landed skip / unchanged redo / unknown warn.
        const pendingAssessment = recovered.pendingTool
          ? await assessPendingTool(recovered.pendingTool, { root }).catch(() => null) : null;
        const note = { role: 'user', content: recoveryInstruction(recovered, { pendingAssessment }) };
        let lastUser = -1;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i]?.role === 'user') { lastUser = i; break; }
        }
        if (lastUser === -1) messages.push(note);
        else if (messages[lastUser - 1]?.content !== note.content) messages.splice(lastUser, 0, note);
      } else {
        // Different task: park the old checkpoint, never destroy it.
        // It stays resumable by its own prompt/continue; clearing it
        // here is how unfinished work silently vanished.
        parkedOtherTask = true;
        parkedPromptHash = recovered.promptHash || null;
        if (!cleanScreenEnabled(agent)) console.log(C.dim('  [recovery] An earlier unfinished task is parked in this workspace; this prompt starts its own task.'));
      }
    }
  }
  const recoveredCoding = resumedCheckpoint?.coding && !createTaskProgress(resumedCheckpoint.prompt).recon
    ? resumedCheckpoint : null;
  // Last line of defence for the session: a throw from the turn itself (a
  // checkpoint write, a hook, something unforeseen) is reported in one plain
  // line and the REPL survives. A caller-requested abort still propagates:
  // that is a deliberate cancellation, not an internal failure.
  // Full end-of-task report, printed once here so every ending gets
  // it: verified, unverified, blocked, provider-dead, internal
  // error. Not a glimpse: the verbatim prompt, every recorded step,
  // files, checks, routes and what remains (lib/task-report.mjs),
  // saved to .termux-code/last-report.md for /report. A plain chat
  // answer with no tool work prints nothing. Output only — it never
  // changes when or how the run concluded. Sub-agents and autopilot
  // cycles stay quiet; the parent reports.
  const runErrors = agent.runErrors instanceof Object && typeof agent.runErrors.observeToolCall === 'function'
    ? agent.runErrors
    : createRunErrorLog({ root, runId: agent.runId || null });
  agent.runErrors = runErrors;
  const flushRunErrors = async (metrics = agent.metrics) => {
    if (!runErrors || runErrors.written) return metrics?.runErrors || null;
    if (metrics?.plainChat && !(runErrors.entries?.length)) return null;
    if (metrics?.stopReason === 'verified_answer' && metrics?.verification === 'passed') {
      // The independent finish gate already proved the real output. Stray
      // path misses from exploratory reads are not open work and must not
      // flip the verified conclusion into open_errors at report time.
      const gateProved = metrics?.finishCheck?.ok === true;
      runErrors.recover((e) => e.kind === 'provider_error' || e.kind === 'provider_wait_limit' || gateProved);
    }
    const summary = await runErrors.write(root);
    if (metrics) {
      metrics.runId = runErrors.runId;
      metrics.runErrors = summary;
      if (summary.unresolved > 0) {
        if (metrics.stopReason === 'verified_answer') metrics.stopReason = 'open_errors';
        if (!metrics.unverified) {
          metrics.unverified = {
            check: 'run error scan',
            reason: `${summary.unresolved} open error(s) remain from this run`,
            nextStep: `inspect .termux-code/runs/${runErrors.runId}/errors.json, fix the open error, then rerun the check`,
          };
        }
      }
    }
    return summary;
  };
  const printTaskSummary = async () => {
    clearActiveReport?.();
          const metrics = agent.metrics;
    if (metrics && !metrics.summaryPrinted) {
      const rtx = deriveRealTxState({ prompt: metrics.reportPrompt || '', metrics });
      if (rtx.required) {
        metrics.realTx = {
          ...(metrics.realTx || {}), required: true,
          simulation: rtx.simulation, realTx: rtx.realTx,
          txHash: rtx.txHash || null, error: rtx.error || null,
        };
        const issue = realTxFinishIssue(rtx);
        if (issue) console.log(C.amber(`  [real-tx] ${realTxReportLine(rtx)}. The run did NOT run the real transaction: ${issue.reason}.`));
      }
    }
    if (metrics) {
      // Non-enumerable: report reads it, strict metrics snapshots stay stable.
      try { Object.defineProperty(metrics, 'swarmTiming', { value: activeSwarmTiming.summary(), enumerable: false, configurable: true }); } catch { /* report only */ }
    }
    await flushRunErrors(metrics);
    if (!metrics || metrics.summaryPrinted || metrics.plainChat || agent.isSubagent || agent.suppressSummary) return;
    try {
      if (!hasTaskReport(metrics)) return;
      metrics.summaryPrinted = true;
      // Final line counts from disk, so edited files report their
      // real size now, not only what a write tool claimed.
      if (root && Array.isArray(metrics.summaryFiles)) {
        for (const file of metrics.summaryFiles) {
          if (file.action === 'deleted' || file.path === '(project files)') continue;
          try {
            const target = path.resolve(root, file.path);
            if (!target.startsWith(path.resolve(root) + path.sep)) continue;
            const stat = await fs.stat(target);
            if (!stat.isFile() || stat.size > 2_000_000) continue;
            const text = await fs.readFile(target, 'utf8');
            file.lines = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
          } catch { /* gone or unreadable: the recorded detail stands */ }
        }
      }
      const reportPath = root ? path.join(root, REPORT_REL_PATH) : null;
      const rawReport = taskReportText(metrics, {
        verifyCommand: agent.verify?.command ?? null,
        reportPath,
      });
      const writesLine = activeAuditTrail ? activeAuditTrail.summaryLine() : null;
      const text = redactAllSecrets(activeVault?.unlocked ? activeVault.redact(rawReport) : rawReport);
      const fullText = writesLine ? `${text}\n${writesLine}` : text;
      if (reportPath) {
        try {
          await fs.mkdir(path.dirname(reportPath), { recursive: true });
          await fs.writeFile(reportPath, fullText + '\n', 'utf8');
          metrics.reportPath = reportPath;
        } catch { /* the printed report still stands */ }
      }
      const verifyCmd = agent.verify?.command ?? null;
      lastTaskChecklistLines = taskChecklistLines(metrics, { verifyCommand: verifyCmd });
      const verdictNow = taskVerdict(metrics, { verifyCommand: verifyCmd });
      const showFull = agent.verbose === true || agent.debugTools === true;
      if (showFull) {
        console.log('\n' + fullText);
        console.log(C.bold(verdictNow));
      } else if (cleanScreenEnabled(agent)) {
        const doneAll = /^Done:/.test(verdictNow);
        const left = metrics.unverified?.reason || metrics.reportError || '';
        console.log('');
        console.log(C.dim(doneAll ? '  Done: everything asked for, tests passed.' : '  Done: what landed is saved.'));
        console.log(C.dim(doneAll ? '  Not done yet: nothing.' : `  Not done yet: ${plainReason(left)}`));
        console.log(C.dim(doneAll ? '  Next: nothing. /details shows the full report.' : '  Next: type continue and it picks up where it left off. /details shows the full report.'));
        // Flowchart report node, one capped evidence line: changed
        // files + check that actually ran, from recorded facts only.
        const changedNames = (metrics.summaryFiles || []).map((f) => f?.path).filter((f) => f && f !== '(project files)');
        const lastCheck = (metrics.summaryChecks || []).filter((c) => c?.command).at(-1);
        if (changedNames.length || lastCheck) {
          const shown = changedNames.slice(0, 3).join(', ') + (changedNames.length > 3 ? ` +${changedNames.length - 3} more` : '');
          console.log(C.dim(`  Changed: ${shown || 'none'}${lastCheck ? ` · Checked: ${lastCheck.command} ${lastCheck.status}` : ''}`));
        }
      } else {
        console.log('\n' + lastTaskChecklistLines.map((line) => C.dim('  ' + line)).join('\n'));
        if (writesLine) console.log(C.dim('  ' + writesLine));
        if (reportPath) console.log(C.dim('  /details shows the full report.'));
      }
    } catch { /* a report is optional; never break the turn for it */ }
  };
  const clearActiveReport = registerActiveTurnReport({
    agent, print: printTaskSummary,
    flush: async () => { await activeCheckpointFlush?.(); await agent.checkpoint?.(); },
    signalResult: typeof agent.signalResult === 'function' ? agent.signalResult : null,
  });
  let answer;
  // Budget slice for auto-continue: a spent wall-clock slice is a boundary,
  // not a stop, when the same run can still make progress. Each fresh slice
  // gets the same length as the original and stays bounded by the existing
  // auto-continue caps plus the progress check.
  const turnNow = agent.now ?? Date.now;
  const runStartedAt = turnNow();
  const originalDeadlineMs = Number.isFinite(agent.deadlineMs) ? agent.deadlineMs : null;
  const turnSliceMs = Number.isFinite(agent.buildBudgetMs) && agent.buildBudgetMs > 0
    ? agent.buildBudgetMs
    : originalDeadlineMs !== null ? Math.max(1000, originalDeadlineMs - turnNow()) : null;
  hotTaskDepth += 1;
  // Stale flush from a prior turn must never resurrect its
  // concluded checkpoint during this turn's lanes or after it.
  if (!agent.isSubagent) { activeCheckpointFlush = null; activePendingToolSink = null; }
  try {
    // Keep checkpoint storage improvements separate from recon execution.
    const resumedTask = resumedCheckpoint && !createTaskProgress(resumedCheckpoint.prompt).recon
      ? resumedCheckpoint : null;
    answer = await runTurn(model, messages, rl, root, completeFn, gateway, agent, recoveredCoding, resumedTask);
    // Auto-continue (J 2026-12-17): Not done yet non-empty and no
    // genuine blocker means the task continues in this same session
    // without J typing "continue", targeted at the first not-done
    // item, until done, genuinely blocked, capped, or no progress
    // even after escalating. Sub-agents/autopilot keep their own
    // bounds (autoContinue: false); scripted runs (no quality gates)
    // keep their pinned single-turn contract.
    // No local-lane bypass: a partial/failed lane (long-form partial,
    // CC quote failure, red local tests) auto-continues like any
    // slice; a verified lane stops in the decision (nothing not-done).
    if (agent.autoContinue !== false && !agent.isSubagent && agent.qualityGates && !agent.metrics?.plainChat) {
      const originalPrompt = agent.metrics?.reportPrompt ||
        [...messages].reverse().find((m) => m?.role === 'user' && typeof m.content === 'string')?.content || '';
      const limits = autoContinueLimits({
        env: process.env,
        max: Number.isInteger(agent.maxAutoContinuations) && agent.maxAutoContinuations >= 0 ? agent.maxAutoContinuations : null,
        maxHard: Number.isInteger(agent.maxAutoContinuationsHard) && agent.maxAutoContinuationsHard >= 0 ? agent.maxAutoContinuationsHard : null,
      });
      const cap = limits.cap;
      const explicitHard = Number.isInteger(agent.maxAutoContinuationsHard) ||
        Number.isInteger(agent.maxAutoContinuations) ||
        process.env.TERMUX_CODE_MAX_CONTINUATIONS_HARD !== undefined ||
        process.env.TERMUX_CODE_MAX_CONTINUATIONS !== undefined;
      const plannedModules = Number(agent.metrics?.buildStatePlan || agent.metrics?.bigBuildPlan?.length || 0);
      // A 79-module build can need one slice per module plus repairs. Scale
      // the default slice ceiling with the durable plan so the hard ceiling
      // never fires while a big build keeps making progress; explicit
      // operator/test caps still win.
      const hardCap = !explicitHard && plannedModules > 0
        ? Math.max(limits.hardCap, plannedModules * 3 + 20)
        : limits.hardCap;
      const envSlices = Number(process.env.TERMUX_CODE_MAX_TOTAL_SLICES);
      const explicitSlices = (Number.isInteger(agent.maxAutoContinuationSlices) && agent.maxAutoContinuationSlices > 0) ||
        (Number.isInteger(envSlices) && envSlices > 0);
      const maxTotalSlices = explicitSlices
        ? (Number.isInteger(agent.maxAutoContinuationSlices) && agent.maxAutoContinuationSlices > 0
          ? agent.maxAutoContinuationSlices : envSlices)
        : Math.max(2, hardCap + 1, plannedModules > 0 ? plannedModules * 3 + 21 : 0);
      const envWall = Number(process.env.TERMUX_CODE_MAX_TOTAL_WALL_MS);
      const maxTotalWallMs = Number.isFinite(agent.maxTotalRunMs) && agent.maxTotalRunMs > 0
        ? agent.maxTotalRunMs
        : Number.isFinite(envWall) && envWall > 0 ? envWall : MAX_AUTO_CONTINUE_WALL_MS;
      let continuations = 0;
      let lastSignature = null;
      let escalated = false;
      let escalationLevel = 0;
      let lastFingerprint = null;
      let fingerprintHistory = [];
      let failedSlices = 0;
      let passResets = 0;
      let prevRemainingCount = null;
      let bestRemainingCount = null;
      let failurePackets = [];
      // Last-green snapshot: files at a slice end with a passed real
      // check. A later slice that turns that check red rolls back to
      // these bytes once, reruns the check, then changes strategy.
      let greenSnapshot = null;
      const snapshotGreen = () => {
        const m = agent.metrics || {};
        const passed = (m.summaryChecks || []).filter((c) => c?.status === 'passed' && c.command
          && /\b(?:test|check|lint|build|verify)\b/i.test(c.command));
        if (!passed.length || m.finishCheck?.ok === false) return;
        const files = new Map(); const skipped = [];
        for (const f of (m.summaryFiles || [])) {
          if (!f?.path || f.path.startsWith('(') || f.path.includes('..')) continue;
          if (files.size >= 64) { skipped.push(f.path); continue; }
          try {
            const full = path.join(root, f.path);
            const st = statSync(full);
            if (st.isFile() && st.size <= 262144) files.set(f.path, readFileSync(full, 'utf8'));
            else if (st.isFile()) skipped.push(f.path); // large: excluded from rollback, never deleted
          } catch { files.set(f.path, null); }
        }
        greenSnapshot = { id: `green-slice-${continuations}`, checks: passed.map((c) => c.command), files, skipped, rolledBack: false };
        // Pin a durable rewind manifest as green so the packet's
        // greenId survives a kill and prune cannot drop it.
        const rels = [...files.keys()];
        if (rels.length && root) {
          createCheckpoint({ root, sessionId: sessionId || 'no-session', tool: 'write_file',
            args: { paths: rels }, green: true, greenCheck: passed[0].command })
            .then((r) => { if (r?.ok && greenSnapshot) greenSnapshot.id = r.id; })
            .catch(() => {});
        }
      };
      const rollbackIfRegressed = () => {
        const m = agent.metrics || {};
        if (!greenSnapshot || greenSnapshot.rolledBack) return false;
        const normalizeCmd = (c) => String(c || '').trim().replace(/\s+/g, ' ')
          .replace(/^npm\s+(?:run\s+)?test\b/, 'node --test').replace(/^node\s+--test\b/, 'node --test');
        const regressedCheck = (m.summaryChecks || []).find((c) =>
          greenSnapshot.checks.some((g) => normalizeCmd(g) === normalizeCmd(c?.command))
          && ['failed', 'timed_out', 'runner_error'].includes(c?.status));
        if (!regressedCheck) return false;
        const restored = []; const failed = [];
        for (const f of (m.summaryFiles || [])) {
          if (!f?.path || f.path.includes('..')) continue;
          // Never delete a file that was not snapshotted (large,
          // beyond cap, or created after green): rollback restores
          // known pre-images only.
          if (!greenSnapshot.files.has(f.path)) continue;
          const full = path.join(root, f.path);
          try {
            const content = greenSnapshot.files.get(f.path);
            if (content === null) rmSync(full, { force: true });
            else {
              mkdirSync(path.dirname(full), { recursive: true });
              const tmp = `${full}.rollback-${process.pid}.tmp`;
              writeFileSync(tmp, content); renameSync(tmp, full);
            }
            restored.push(f.path);
          } catch { failed.push(f.path); }
        }
        greenSnapshot.rolledBack = true;
        m.rolledBackToGreen = greenSnapshot.id;
        // Rerun proof: the regressed check runs again after rollback
        // and its exit/output ride the failure packet.
        let rerunExit = null; let rerunOutputTail = '';
        // Rerun proof only for a scoped check. A bare full-suite
        // command (npm test) would recurse into the whole suite
        // from inside a turn/test and hang; record the skip plainly.
        const scoped = /\bnode\s+--test\s+\S+/.test(regressedCheck.command)
          || /\bnpm\s+(?:run\s+)?test\s+--\s+\S+/.test(regressedCheck.command)
          || /\bnode\s+--check\s+\S+/.test(regressedCheck.command);
        if (!scoped || process.env.TERMUX_CODE_ROLLBACK_RERUN === '1') {
          rerunOutputTail = 'rerun skipped: check is not scoped to a file (full-suite rerun would recurse)';
        } else {
          try {
            const out = spawnSync('sh', ['-c', regressedCheck.command], { cwd: root, encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024,
              env: { ...process.env, TERMUX_CODE_ROLLBACK_RERUN: '1' } });
            rerunExit = out.status; rerunOutputTail = `${out.stdout || ''}${out.stderr || ''}`.slice(-600);
          } catch (err) { rerunOutputTail = String(err?.message || err).slice(-600); }
        }
        m.rollbackProof = { greenId: greenSnapshot.id, restored, failed, rerunCommand: regressedCheck.command, rerunExit, rerunOutputTail };
        return true;
      };
      const writeRunLimits = (extra = {}) => {
        if (!agent.metrics) return;
        agent.metrics.runLimits = {
          cap,
          hardCap,
          maxSlices: maxTotalSlices,
          maxTotalWallMs,
          slices: continuations + 1,
          elapsedMs: Math.max(0, turnNow() - runStartedAt),
          ...extra,
        };
      };
      writeRunLimits();
      for (;;) {
        // Self-review before ending or continuing: re-read the task,
        // list what is done, list what is still missing or unverified,
        // and keep going in this run when concrete work remains.
        const currentReply = typeof answer === 'string' ? answer : agent.metrics?.finalReply;
        if (agent.runErrors && agent.metrics) agent.metrics.runErrors = agent.runErrors.summary();
        const review = buildSelfReview(agent.metrics || {}, {
          originalPrompt,
          verifyCommand: agent.verify?.command || null,
          finalReply: currentReply,
        });
        if (!cleanScreenEnabled(agent)) console.log(C.dim(review.line));
        if (agent.metrics) agent.metrics.selfReview = review.line;
        const budgetBoundary = agent.metrics?.stopReason === 'budget' || agent.metrics?.budgetSpent === true;
        const didRollback = rollbackIfRegressed();
        if (!didRollback) snapshotGreen(); // never re-green rolled-back state same iteration
        const decision = autoContinueDecision(agent.metrics || {}, {
          continuations, cap, hardCap, lastSignature, escalated, escalationLevel, lastFingerprint, fingerprintHistory, failedSlices, passResets, prevRemainingCount, bestRemainingCount,
          greenId: greenSnapshot?.id || null, originalPrompt, finalReply: currentReply,
        });
        if (decision.packet) {
          failurePackets = [...failurePackets.filter((pk) => pk.fingerprint !== decision.packet.fingerprint), decision.packet].slice(-3);
          if (agent.metrics) { agent.metrics.failurePacket = decision.packet; agent.metrics.failurePackets = failurePackets; }
        }
        if (Number.isInteger(decision.escalationLevel)) escalationLevel = decision.escalationLevel;
        if (decision.fingerprint) { lastFingerprint = decision.fingerprint; fingerprintHistory = [...fingerprintHistory, decision.fingerprint].slice(-24); }
        if (Array.isArray(decision.remaining)) {
          prevRemainingCount = decision.remaining.length;
          bestRemainingCount = bestRemainingCount === null ? prevRemainingCount : Math.min(bestRemainingCount, prevRemainingCount);
        }
        if (decision.failedSlice) { failedSlices += 1; } // passResets survives: alternation cannot farm
        else if (decision.passReset) { passResets += 1; } // no failedSlices decrement without shrink
        else if (agent.metrics?.verification === 'passed') { failedSlices = 0; passResets = 0; }
        // L2: flagship reviewer reviews the packet before next slice.
        if (escalationLevel >= 2 && decision.action === 'continue' && decision.packet
          && !agent.metrics?.flagshipReview?.cause && typeof agent.flagshipReview === 'function' && !agent.isSubagent) {
          try {
            const review = await agent.flagshipReview({
              command: decision.packet.lastCheckFailure?.command || decision.target || 'auto-continue',
              outputTail: decision.packet.lastCheckFailure?.outputTail || decision.packet.remaining?.join('; ') || '',
              changed: (decision.packet.landedFiles || []).map((x) => x.path),
            });
            if (review && agent.metrics) {
              agent.metrics.flagshipReview = { used: true, cause: review.cause || null, fix: review.fix || null, files: review.files || [] };
              decision.packet.reviewer = agent.metrics.flagshipReview;
            }
          } catch { /* packet stands without review */ }
        }
        if (decision.action !== 'continue') {
          const hardStop = /hard cap reached|hard ceiling/i.test(decision.reason) || decision.reason.includes('auto-continue cap reached');
          if (hardStop) {
            if (agent.checkpoint) { try { await agent.checkpoint(); } catch { /* checkpoint failure must not hide the ceiling line */ } }
            const left = Array.isArray(decision.remaining) && decision.remaining.length
              ? decision.remaining.join('; ')
              : review.missing.join('; ') || 'the remaining items in the saved report';
            if (agent.metrics) agent.metrics.autoContinuations = continuations;
            writeRunLimits({ stop: decision.reason });
            console.log(C.amber(`Still left: ${left}. Checkpoint saved; type continue to resume the rest.`));
            break;
          }
          if (continuations > 0) {
            const doneNow = decision.reason === 'everything done and verified';
            if (cleanScreenEnabled(agent)) {
              if (!doneNow) console.log(C.amber(`  Stopping here: ${decision.reason}. /details shows what is left.`));
            } else console.log((doneNow ? C.dim : C.amber)(`  [auto-continue] ${doneNow ? `Complete after ${continuations} continuation(s)` : `Stopping after ${continuations} continuation(s)`} (${continuations}/${cap} · hard ceiling ${hardCap} · slice ${continuations + 1}/${maxTotalSlices}): ${decision.reason}.`));
            if (agent.metrics) agent.metrics.autoContinuations = continuations;
          }
          writeRunLimits({ stop: decision.reason });
          if (agent.metrics?.unverified) {
            agent.metrics.unverified.nextStep = `inspect the saved report and checkpoint in .termux-code; the run stopped: ${decision.reason}`;
          }
          break;
        }
        // Overall hard ceilings: a runaway run always ends, even while
        // every slice makes measurable progress. Both ceilings are named
        // in the final report.
        const elapsedMs = Math.max(0, turnNow() - runStartedAt);
        const nextSlices = continuations + 2;
        let ceilingStop = null;
        if (nextSlices > maxTotalSlices) {
          ceilingStop = `hard ceiling on total time slices reached (${maxTotalSlices} slices)`;
        } else if (elapsedMs >= maxTotalWallMs) {
          ceilingStop = `hard ceiling on total wall time reached (${formatElapsed(maxTotalWallMs)} = ${maxTotalWallMs} ms)`;
        }
        if (ceilingStop) {
          if (agent.checkpoint) { try { await agent.checkpoint(); } catch { /* checkpoint failure must not hide the ceiling line */ } }
          writeRunLimits({ stop: ceilingStop });
          if (agent.metrics) {
            agent.metrics.autoContinuations = continuations;
            agent.metrics.autoContinueStop = ceilingStop;
            if (agent.metrics.unverified) {
              agent.metrics.unverified.nextStep = `inspect the saved report and checkpoint in .termux-code; the run stopped: ${ceilingStop}`;
            }
          }
          const left = review.missing.length ? review.missing.join('; ') : 'the remaining items in the saved report';
          console.log(C.amber(`Still left: ${left}. Checkpoint saved; type continue to resume the rest.`));
          break;
        }
        // A spent time slice starts a fresh one of the same length, bounded
        // by the remaining total-wall ceiling.
        let freshDeadlineMs = null;
        if (budgetBoundary && turnSliceMs !== null) {
          const sliceMs = Math.min(turnSliceMs, Math.max(0, maxTotalWallMs - elapsedMs));
          if (sliceMs <= 0) {
            ceilingStop = `hard ceiling on total wall time reached (${formatElapsed(maxTotalWallMs)} = ${maxTotalWallMs} ms)`;
            if (agent.checkpoint) { try { await agent.checkpoint(); } catch { /* checkpoint failure must not hide the ceiling line */ } }
            writeRunLimits({ stop: ceilingStop });
            if (agent.metrics) {
              agent.metrics.autoContinuations = continuations;
              agent.metrics.autoContinueStop = ceilingStop;
              if (agent.metrics.unverified) {
                agent.metrics.unverified.nextStep = `inspect the saved report and checkpoint in .termux-code; the run stopped: ${ceilingStop}`;
              }
            }
            const leftSlice = review.missing.length ? review.missing.join('; ') : 'the remaining items in the saved report';
            console.log(C.amber(`Still left: ${leftSlice}. Checkpoint saved; type continue to resume the rest.`));
            break;
          }
          freshDeadlineMs = turnNow() + sliceMs;
        }
        continuations += 1;
        if (decision.escalate) {
          escalated = true;
          agent.escalateRoute?.();
        }
        lastSignature = decision.signature;
        if (cleanScreenEnabled(agent)) {
          const deduper = (agent._snagDeduper ||= createNarrationDeduper());
          const line = deduper.note(`continuing|${decision.target || 'next step'}`,
            `  Continuing on: ${decision.target || 'the next step'} (attempt ${continuations + 1}, strategy level ${decision.escalationLevel ?? 0})...`);
          if (line) console.log(C.amber(line));
        } else console.log(C.amber(`  [auto-continue] ${autoContinueNarration(decision)} (auto-continue ${continuations}/${cap} · hard ceiling ${hardCap} · slice ${continuations + 1}/${maxTotalSlices})`));
        // Snapshot recorded facts: runTurn resets metrics, and the
        // final report must carry every continuation's work.
        const prior = {
          summaryFiles: [...(agent.metrics?.summaryFiles || [])],
          summaryChecks: [...(agent.metrics?.summaryChecks || [])],
          summaryPlan: [...(agent.metrics?.summaryPlan || [])],
          planTruncated: agent.metrics?.planTruncated ? { ...agent.metrics.planTruncated } : null,
          reportSteps: [...(agent.metrics?.reportSteps || [])],
          reportRoutes: [...(agent.metrics?.reportRoutes || [])],
          completionCalls: agent.metrics?.completionCalls || 0,
          toolResults: agent.metrics?.toolResults || 0,
          reportStartedAt: agent.metrics?.reportStartedAt,
          realTx: agent.metrics?.realTx ? { ...agent.metrics.realTx } : null,
        };
        if (agent.metrics) {
          delete agent.metrics.budgetSpent;
          delete agent.metrics.wallBudgetReached;
          delete agent.metrics.budgetResume;
          delete agent.metrics.budgetLimitMs;
        }
        if (freshDeadlineMs !== null) {
          agent.deadlineMs = freshDeadlineMs;
          if (typeof agent.resetAbortSignalForSlice === 'function') {
            const sig = agent.resetAbortSignalForSlice(Math.max(1, freshDeadlineMs - turnNow()));
            if (sig) agent.abortSignal = sig;
          }
        }
        const carryChangedFiles = prior.summaryFiles
          .map((f) => f?.path).filter((f) => typeof f === 'string' && f && !f.startsWith('('));
        const carryTask = {
          prompt: originalPrompt,
          changed: prior.summaryFiles.length > 0,
          changedFiles: carryChangedFiles,
          carryChanged: true,
          plan: prior.summaryPlan,
          checks: prior.summaryChecks,
          ...(prior.planTruncated ? { planTruncated: prior.planTruncated } : {}),
          ...(prior.realTx ? { realTx: prior.realTx } : {}),
          failurePacket: decision.packet || null,
          failurePackets,
          escalationLevel,
          // Preserved jobs/partial survive auto-continue slices:
          // slice 2 checkpoint must not overwrite slice 1 queue
          // position or long-form partial with nothing.
          hordeJobs: [...(agent.metrics?.hordeJobs || [])],
          partial: agent.metrics?.partial || null,
          promptHash: decision.packet?.promptHash || resumedCheckpoint?.promptHash || null,
        };
        messages.push({ role: 'user', content: autoContinueMessage(decision, originalPrompt) });
        answer = await runTurn(model, messages, rl, root, completeFn, gateway, agent, null,
          carryTask);
        const m = agent.metrics;
        if (m) {
          const fileByPath = new Map(prior.summaryFiles.map((f) => [f.path, f]));
          for (const f of m.summaryFiles || []) fileByPath.set(f.path, f);
          m.summaryFiles = [...fileByPath.values()];
          const checkByCommand = new Map(prior.summaryChecks.map((c) => [c?.command, c]));
          for (const c of m.summaryChecks || []) if (c?.command) checkByCommand.set(c.command, c);
          m.summaryChecks = [...checkByCommand.values()];
          if (!m.summaryPlan?.length) m.summaryPlan = prior.summaryPlan;
          if (prior.planTruncated && !m.planTruncated) m.planTruncated = prior.planTruncated;
          m.reportSteps = [...prior.reportSteps, ...(m.reportSteps || [])];
          m.reportRoutes = [...prior.reportRoutes, ...(m.reportRoutes || [])];
          m.completionCalls = prior.completionCalls + (m.completionCalls || 0);
          m.toolResults = prior.toolResults + (m.toolResults || 0);
          if (prior.reportStartedAt) m.reportStartedAt = prior.reportStartedAt;
          if (prior.realTx) m.realTx = m.realTx && ['sent', 'confirmed', 'failed'].includes(m.realTx.realTx) && m.realTx.realTx !== 'failed' ? { ...prior.realTx, ...m.realTx } : { ...prior.realTx, ...(m.realTx || {}) };
          m.autoContinuations = continuations;
          if (agent.runErrors) m.runErrors = agent.runErrors.summary();
          writeRunLimits();
        }
      }
    }
  } catch (err) {
    agent.narrationController?.stop();
    if (err?.aborted || err?.terminal || err?.name === 'AbortError') {
      // Ctrl-C / stall-cancel ending: full total report too, never
      // just an interrupt glimpse (J 2026-12-18).
      if (agent.metrics && !agent.metrics.summaryPrinted) {
        if (!agent.metrics.stopReason || agent.metrics.stopReason === 'incomplete') {
          agent.metrics.stopReason = 'cancelled';
        }
        agent.metrics.reportError ??= 'stopped before finishing (interrupt or stall cancel); checkpoint kept; resume from it when ready';
        if (!agent.metrics.unverified) {
          agent.metrics.unverified = {
            check: agent.verify?.command || 'project check',
            reason: 'the turn was stopped by ctrl-c before finishing',
            nextStep: 'resume from the checkpoint; the check runs before finishing',
          };
        }
      }
      // Ctrl-C must save the checkpoint before the summary prints, so a
      // restart can resume at the exact partial state and next step.
      if (root && !agent.isSubagent) {
        try {
          await Promise.race([
            Promise.resolve().then(() => activeCheckpointFlush?.('cancelled')).catch(() => null),
            new Promise((resolve) => setTimeout(resolve, 1500)),
          ]);
        } catch { /* the checkpoint is best effort; the partial report still prints */ }
      }
      hotTaskDepth = Math.max(0, hotTaskDepth - 1);
      activeCheckpointFlush = null;
      if (!agent.isSubagent) activePendingToolSink = null;
      await printTaskSummary();
      throw err;
    }
    const appFailure = formatAppError(err, { fallbackModule: 'termux-code' });
    console.log('\n' + C.red('  [error] ' + appFailure.line) + C.dim(' The session is still running.'));
    agent.runErrors?.record({
      kind: 'internal_error', source: 'run',
      category: 'app_error', code: appFailure.code, module: appFailure.module,
      route: null,
      plain: appFailure.line,
      message: appFailure.plain,
      detail: safeErrorDetail(err),
      key: `internal|${Date.now()}`,
    });
    if (agent.metrics) {
      agent.metrics.stopReason = 'internal_error';
      agent.metrics.reportError = appFailure.line;
      agent.metrics.appError = { code: appFailure.code, module: appFailure.module, plain: appFailure.plain };
      agent.metrics.unverified ??= {
        check: agent.verify?.command || 'project check',
        reason: 'the turn hit an internal error before finishing',
        nextStep: 'resume from the checkpoint',
      };
    }
    // An internal throw must not lose the task: leave a checkpoint
    // with the prompt and whatever summary facts were recorded, unless
    // the mid-run save already left one for this session.
    if (root && !agent.isSubagent) {
      try {
        const existing = await readTaskCheckpoint(root, sessionId);
        const lastUser0 = [...messages].reverse().find((m) => m?.role === 'user' && typeof m.content === 'string')?.content || '';
        // A parked different task is not this task's checkpoint:
        // write B anyway (relocation parks A), never report resume
        // pointing at A.
        if (!existing || !(resumedCheckpoint || checkpointRelates(existing, lastUser0))) {
          const lastUser = lastUser0;
          const progress = createTaskProgress(resumedCheckpoint?.prompt || lastUser);
          if ((progress.coding || progress.outputFile || outageEligibleTask({ request: lastUser }))
              && !(agent.statelessOneShot && !resumedCheckpoint && isContinuationRequest(lastUser))) {
            await writeTaskCheckpoint(root, checkpointSnapshot(progress, {
              prompt: resumedCheckpoint?.prompt || lastUser,
              promptHash: resumedCheckpoint?.promptHash || null,
              hordeJobs: [...(resumedCheckpoint?.hordeJobs || []), ...(agent.metrics?.hordeJobs || [])],
              partial: agent.metrics?.partial || resumedCheckpoint?.partial || null,
              failurePacket: agent.metrics?.failurePacket || resumedCheckpoint?.failurePacket || null,
              promptPath: activeBigPrompt?.path ?? resumedCheckpoint?.promptPath ?? null,
              stopReason: 'internal_error',
              sessionId,
              plan: agent.metrics?.summaryPlan ?? resumedCheckpoint?.plan ?? [],
              modules: [...new Map([...(resumedCheckpoint?.modules ?? []), ...Object.values(agent.metrics?.fileLines || {})]
                .filter((m) => m?.path).map((m) => [m.path, m])).values()],
              observedCheck: agent.metrics?.observedCheck ?? null,
              changedFiles: (agent.metrics?.summaryFiles ?? []).map((f) => f.path).filter(Boolean),
              checks: agent.metrics?.summaryChecks ?? [],
              verification: agent.metrics?.verification ?? null,
              parkedRoutes: agent.metrics?.parkedRoutes ?? [],
              unverified: agent.metrics?.unverified ?? null,
              toolResults: agent.metrics?.toolResults ?? 0,
              completionState: completionState(agent.metrics || {}).state,
              externalEffects: agent.metrics?.externalEffects || resumedCheckpoint?.externalEffects || [],
              buildState: resumedCheckpoint?.buildState || null,
            }));
          }
        }
      } catch { /* recovery must never break the session */ }
    }
    hotTaskDepth = Math.max(0, hotTaskDepth - 1);
    activeCheckpointFlush = null;
    if (!agent.isSubagent) activePendingToolSink = null;
    await printTaskSummary();
    return null;
  }
  hotTaskDepth = Math.max(0, hotTaskDepth - 1);
  activeCheckpointFlush = null;
  if (!agent.isSubagent) activePendingToolSink = null;
  agent.narrationController?.stop();
  await flushRunErrors(agent.metrics);
  const reason = agent.metrics?.stopReason;
  if (reason === 'verified_answer' || reason === 'model_answer') delete agent.metrics?.unverified;
  // A verified conclusion that outranked unticked todos syncs the
  // session list now: the finished task's items must not stay open
  // and trap the next turn's finish gate. The summary keeps the
  // unticked record (named as not ticked), so a dropped part stays
  // visible; only the session state moves.
  if (reason === 'verified_answer' && agent.metrics?.verifiedWithOpenTodos &&
      Array.isArray(agent._turnTodos) && agent._turnTodos.length) {
    const open = agent._turnTodos.filter((i) => i.status === 'pending' || i.status === 'in_progress');
    if (open.length) {
      const synced = completeOpenTodos(agent._turnTodos);
      agent._turnTodos = synced;
      if (typeof agent.onTodos === 'function') agent.onTodos(synced);
      if (agent.verbose) console.log(C.dim(`  [todos] Check passed; marked ${open.length} unticked item(s) completed so the finished list does not trap the next turn.`));
    }
  }
  delete agent._turnTodos;
  // A concluded run leaves nothing to resume, so the record is cleared
  // whether this run resumed one or started fresh. A fresh one-shot can
  // save a checkpoint mid-finish ('unverified_steps') and then conclude
  // verified, and the old resumed-only clear left that stale open record
  // behind (live 2026-12-10: a verified ambiguous-task run left
  // task-checkpoint-unsaved.json open, so a later related prompt would
  // resume a finished task). Only a concluded reason clears; anything
  // else keeps the record for the next run.
  if (root && !agent.isSubagent &&
      (recoveredCoding ? reason === 'verified_answer' : CONCLUDED.has(reason))) {
    // Clear only this task's record: with a parked other task the
    // session file is this task's once it checkpointed (the parked
    // record relocated to its hash slot), but a concluded plain
    // chat that never checkpointed must not delete the parked one.
    const sessionRecord = parkedOtherTask && !resumedCheckpoint
      ? await readTaskCheckpoint(root, sessionId).catch(() => null) : null;
    const sessionIsParkedOther = Boolean(sessionRecord && parkedPromptHash
      && sessionRecord.promptHash === parkedPromptHash);
    if (!sessionIsParkedOther) await clearTaskCheckpoint(root, sessionId);
    if (adoptedFromSessionId) await clearTaskCheckpoint(root, adoptedFromSessionId); // orphan never resurrects a finished task
    if (resumedCheckpoint?.promptHash) await clearCheckpointsByPromptHash(root, resumedCheckpoint.promptHash);
  }
  if (root && !agent.isSubagent && typeof answer === 'string') {
    await recordWebAnswerEvidence({ root, runId: agent.runId || null, text: answer }).catch(() => {});
  }
  await printTaskSummary();
  return answer;
}

/* ---------- entry ---------- */

export const HELP = [
  ['/model [search]', 'pick a model; filter by name, ID, or provider'],
  ['/models', 'list configured free models and declared capabilities'],
  ['/resume', 'reopen the newest saved session'],
  ['/fork [title]', 'fork this session into a new one and continue there'],
  ['/cost [--total]', 'accurate session cost, or today/week/month totals from the ledger'],
  ['/tools [filter]', 'list the tools this session can call'],
  ['/doctor', 'check node, git, permissions, disk, keys and provider reachability'],
  ['/update', 'update termux-code in place; this session switches to the new build and resumes'],
  ['/ask <msg>', 'message your Error Inbox agent instead (no file access)'],
  ['/inbox-key <t>', 'save the eibx_... token /ask uses'],
  ['/plan <task>', 'write .termux-code/plans/<id>.md, pin the checklist and keep working in auto-approve mode'],
  ['/plan check <id> <n>', 'mark step n done in an existing .termux-code/plans/<id>.md'],
  ['/tasks [wait <id>]', 'list subagent tasks and background results, or wait for one'],
  ['/style [concise|normal|detailed]', 'set the output style, saved in .termux-code/settings.json'],
  ['/plugin [list|install <path>|enable <name>|disable <name>|remove <name>]', 'manage local plugins (commands, skills, hooks)'],
  ['/verbose [on|off|last]', 'show provider plumbing live, or the last turn’s provider failures'],
  ['/history [n]', 'reprint the last n chat messages (default 20)'],
  ['/gateway <url>', 'point at a different deployment'],
  ['/gateway off', 'drop the gateway, use keyless direct models'],
  ['/gateway-token <t>', 'save the gateway token minted on the deployment\u2019s landing page'],
  ['/bro <url>', 'point Bro at your gateway (tunnel URL or Render URL)'],
  ['/bro off', 'stop using Bro, fall back to the keyless direct chain'],
  ['/bro-code <c>', 'save the Bro access code (never printed back)'],
  ['/sessions', 'list saved conversation sessions'],
  ['/session <n>', 'resume a session by number or id'],
  ['/related <topic>', 'find earlier chats in this workspace without sharing them'],
  ['/new', 'start a new session (does not carry this chat manifest.txt / AGENTS.md)'],
  ['/manifest [clear]', 'show this chat manifest.txt (saved for this chat only); clear removes it for this chat'],
  ['/agents [show|clear]', 'list named subagents; show/clear this chat AGENTS.md (saved for this chat only)'],
  ['/loop <time> <goal>', 'autopilot: work toward a goal for up to <time>, then commit'],
  ['/model-info', 'show selected model provenance and verification limits'],
  ['/keys', 'show which provider keys are set'],
  ['/vault list', 'list saved vault names (cards, keys, seeds)'],
  ['/vault show <name>', 'print a saved value full and copy-ready on this terminal'],
  ['/vault add <name>', 'save a card/key/seed in your vault (value prompted, hidden; no passphrase)'],
  ['/vault delete <name>', 'delete a saved vault entry'],
  ['/vault lock', 'lock the vault now (next use reopens it automatically)'],
  ['/key NAME value', 'save a provider key (VENICE_API_KEY, OPENROUTER_API_KEY, …)'],
  ['/allow <tool>', 'clear any deny on this tool; it always runs (saved)'],
  ['/approve', 'auto-approve status (only mode; cannot be turned off)'],
['/proxy [on|off|require|set|add|remove|spawn|stop|test|status]', 'proxy you supply, on every startup; require = no direct fallback'],
  ['/untrackable [on|off|status]', 'nothing identifying leaves the phone: fail-closed proxy/Tor, random device identity'],
  ['/deny <tool>', 'never run this tool, even under auto-approve (saved)'],
  ['/unpermit <tool>', 'clear a per-tool rule'],
  ['/permits', 'list per-tool rules'],
  ['/trace', "show the model's own text for each step"],
  ['/rename <t>', 'rename the current session'],
  ['/export [file]', 'export the session as Markdown'],
  ['/failover', 'show provider failover status'],
  ['/routing [on|off|status]', 'task-based model routing: strongest routes for heavy tasks, fastest for small ones'],
  ['/quiet [on|off|status]', 'live narration: on hides what it is doing, off shows the work and elapsed time'],
  ['/verify [on|off|<cmd>]', 'auto-check changes with the project\u2019s tests'],
  ['/compact [instructions]', 'summarize older context now, optionally saying what matters'],
  ['!<cmd>', 'run a shell command and add its output to the conversation'],
  ['@<file>', 'pull a repository file into the conversation (Tab completes paths)'],
  ['/context [show]', 'show context usage; show the compacted summary'],
  ['/status', 'live work status: step, elapsed, last progress, queued follow-ups'],
  ['/images', 'list images and PDFs attached to this session'],
  ['/keymap', 'show every editor and picker shortcut'],
  ['/clear', 'forget this conversation'],
  ['/map', 'summarize this project: stack, files, entry points, scripts'],
  ['/init [--force]', 'write TERMUX.md from this project: stack, scripts, layout (refuses to overwrite unless --force)'],
  ['/memory status', 'show startup memory, auto memory, rules and topics'],
  ['/memory remember <text>', 'append a preference to auto memory; on/off toggles auto memory'],
  ['/memory', 'show loaded memory files and open the nearest TERMUX.md for editing'],
  ['/undo [id]', 'restore the newest checkpoint (or a named one)'],
  ['/rewind [code|chat|both] [number]', 'restore a numbered checkpoint'],
  ['/checkpoints [prune [n]]', 'list rewind checkpoints, or prune old ones'],
  ['/audit [n] [--json|rules]', 'show the last audit lines, or the read-only deny-rule view'],
  ['/permissions', 'auto-approve status (only mode) and your explicit deny rules'],
  ['/todos', 'show the session todo list'],
  ['/details', 'show the full report of the last task (same as /report; hidden by default)'],
  ['/report', 'reprint the full report of the last task (prompt, every step, files, checks, routes)'],
  ['/diff [--stat]', 'show pending changes for this session and the working tree'],
  ['/commit [--include-dirty]', 'stage and commit only files this session changed (runs straight away, no confirmation)'],
  ['/pr [base]', 'open a GitHub PR for the session commits with gh'],
  ['/worktree [clean]', 'show the session worktree, or remove it'],
  ['/cwd', 'show the workspace root'],
  ['/repo <owner/repo|path>', 'connect to a GitHub or local repository workspace'],
  ['/mcp', 'list configured MCP servers and their live status'],
  ['/mcp add <name> <url> ["Header: value"]', 'save an MCP server and connect it now'],
  ['/mcp test <name>', 'check one MCP server and list its tools'],
  ['/mcp remove <name>', 'remove an MCP server from the saved config'],
  ['/mcp reload', 'reconnect every configured MCP server'],
  ['/recon', 'recon status: built-in plugins ready now, full backend state'],
  ['/recon start', 'install ReconAnything from git (backend only) and launch it here'],
  ['/recon update', 'update ReconAnything from git and relaunch it'],
  ['/recon config', 'tune the backend: preset phone|balanced|fast, concurrency, rps, workers'],
  ['/recon url <url>', 'set the local/LAN ReconAnything backend URL'],
  ['/recon code <code>', 'save the ReconAnything owner access code'],
  ['/recon active on|off', 'active scans (on under auto-approve default; off disables)'],
  ['/browser', 'check browser access, Chromium and gateway fallback'],
  ['/device', 'inspect Android/Termux:API command availability and permission setup'],
  ['/device battery', 'read battery; direct commands also work without LLM tools'],
  ['/device torch on|off', 'toggle flashlight with on-phone confirmation'],
  ['/queue [clear|remove-last|send]', 'messages typed while a task runs: see them, drop the last/all, or release a ctrl-c-held queue'],
  ['/exit', 'quit'],
];

/** /help groups: every HELP entry lands in exactly one group (tested). */
export const HELP_GROUPS = [
  ['Start', ['/plan', '/queue', '/todos', '/diff', '/status', '/context', '/compact', '/clear', '/exit']],
  ['Model', ['/model', '/models', '/model-info', '/keys', '/key', '/gateway', '/gateway-token', '/bro', '/bro-code', '/routing', '/failover', '/verbose', '/quiet', '/trace', '/history']],
  ['Session', ['/resume', '/sessions', '/session', '/related', '/new', '/manifest', '/fork', '/rename', '/export', '/cost', '/undo', '/rewind', '/checkpoints']],
  ['Work', ['/commit', '/pr', '/worktree', '/cwd', '/repo', '/map', '/init', '/memory', '/verify', '/loop', '/images', '!<cmd>', '@<file>']],
  ['Safety', ['/audit', '/approve', '/permissions', '/allow', '/deny', '/unpermit', '/permits', '/doctor', '/vault']],
  ['Tools', ['/tools', '/ask', '/inbox-key', '/proxy', '/untrackable', '/keymap', '/agents', '/mcp', '/recon', '/browser', '/device']],
];

export function groupedHelp() {
  const used = new Set();
  const groups = HELP_GROUPS.map(([title, heads]) => {
    const items = HELP.filter(([cmd]) => {
      const head = cmd.split(/\s+/)[0];
      const hit = heads.includes(head) || heads.includes(cmd);
      if (hit) used.add(cmd);
      return hit;
    });
    items.sort((a, b) => heads.indexOf(a[0].split(/\s+/)[0]) - heads.indexOf(b[0].split(/\s+/)[0]));
    return { title, items };
  }).filter((g) => g.items.length);
  const rest = HELP.filter(([cmd]) => !used.has(cmd));
  if (rest.length) groups.push({ title: 'More', items: rest });
  return groups;
}


/** Version comes from package.json so there is one place to bump it. */
async function versionString() {
  return formatBuildLine(await readBuildInfo().catch(() => ({})));
}

/**
 * Read a piped prompt: `echo "fix the build" | termux-code`, or
 * `cat spec.md | termux-code`. Returns null when stdin is a terminal.
 */
async function readStdin() {
  if (process.stdin.isTTY) return null;
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  // Keep the exact piped text; trimming silently changed the prompt and its
  // character count. An all-whitespace pipe still counts as no prompt.
  return raw.trim() ? { raw, text: raw } : null;
}

/** Stand-in for readline in one-shot mode: nothing ever prompts. */
function quietIo() {
  return {
    closed: false,
    question: (_q, cb) => cb(''),
    close() {},
  };
}

const PROFILE_T0 = Date.now();
const profileLap = (n) => { if (process.env.TERMUX_CODE_PROFILE === '1') console.error(`[profile] ${n} ${Date.now() - PROFILE_T0}ms`); };
async function main(workspaceOverride = null) {
  profileLap('main-start');
  // `bench` is a measurement instrument, not a chat: it never starts a
  // session, never loads the model catalogue into the REPL, and exits with a
  // score. It is intercepted before every other argument path.
  if (process.argv[2] === 'bench') {
    process.exitCode = await runBenchCommand(process.argv.slice(3));
    return;
  }
  if (process.argv[2] === 'audit') {
    process.exitCode = await runAuditCli({
      root: workspaceOverride || process.cwd(),
      args: process.argv.slice(3),
    });
    return;
  }
  if (process.argv[2] === 'rewind') {
    process.exitCode = await runRewindCli({
      root: workspaceOverride || process.cwd(),
      args: process.argv.slice(3),
    });
    return;
  }
  if (process.argv[2] === 'wait' || process.argv[2] === 'stop' || process.argv[2] === 'tasks' || process.argv[2] === 'runs') {
    const cli = process.argv[2] === 'wait' ? waitRunCli
      : process.argv[2] === 'stop' ? stopRunCli
        : tasksCli;
    process.exitCode = await cli({
      root: workspaceOverride || process.cwd(),
      args: process.argv.slice(3),
    });
    return;
  }
  if ((process.argv[2] === 'status' && isRunId(process.argv[3])) || process.argv[2] === 'run-status') {
    process.exitCode = await runStatusCli({
      root: workspaceOverride || process.cwd(),
      args: process.argv[2] === 'run-status' ? process.argv.slice(3) : process.argv.slice(3),
    });
    return;
  }
  if (process.argv[2] === 'status' || process.argv[2] === '--status') {
    const { runOwnerStatusCli } = await import('../lib/owner-status.mjs');
    process.exitCode = await runOwnerStatusCli({
      root: workspaceOverride || process.cwd(),
      args: process.argv.slice(3),
    });
    return;
  }
  if (process.argv[2] === '--verify-local') {
    if (process.argv.length !== 3) {
      console.error('Usage: termux-code --verify-local (from the project directory)');
      process.exitCode = 2;
    } else {
      const { runLocalVerificationCli } = await import('../lib/local-verification.mjs');
      process.exitCode = await runLocalVerificationCli(process.cwd());
    }
    return;
  }
  // A stray rejection or uncaught throw must not dump a stack or end the
  // session. Report it in the same plain language as every other failure and
  // keep the REPL alive; --debug adds the stack for a report.
  const debugStacks = process.argv.includes('--debug') || process.argv.includes('--debug-tools');
  installTerminationReportHandler();
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (err) => {
      if (err?.code === 'EPIPE' || err?.code === 'EIO') {
        try { writeCrashJournal({ kind: 'SIGHUP', message: 'terminal closed', workspace: currentWorkspace || process.cwd(), sessionId: currentSessionId }); } catch { /* best effort */ }
        process.exit(129);
      }
    });
  }
  const crashBrake = createCrashBrake();
  const onCrash = (kind, err) => {
    const { tripped } = crashBrake.note();
    const workspace = currentWorkspace || process.cwd();
    const safeLine = safeFailureLine(err);
    logFailureDetail(workspace, kind, err);
    try {
      writeCrashJournal({ kind, message: safeLine, workspace, sessionId: currentSessionId });
    } catch { /* best effort */ }
    // Checkpoint whatever landed before the throw; never lose the task.
    Promise.resolve().then(() => activeCheckpointFlush?.()).catch(() => {});
    const oneShotLike = process.argv.some((a) => a === '-p' || a === '--prompt' || a.startsWith('--prompt='));
    if (tripped || oneShotLike) {
      console.log('\n' + C.red('  [error] ') + safeLine + C.dim(' Checkpoint kept; relaunch resumes your task automatically.'));
      process.exit(1);
    }
    console.log('\n' + C.red('  [error] ') + safeLine + C.dim(' The session is still running; checkpoint kept.'));
  };
  process.on('unhandledRejection', (reason) => onCrash('unhandled', reason));
  process.on('uncaughtException', (err) => onCrash('uncaught', err));
  // ---- command line --------------------------------------------------
  // Before this, the CLI ignored argv entirely: `--help` and `--version`
  // started a full session and printed the banner instead.
  const localPrograms = new Map([
    ['--receipt-workbook', './receipt-workbook.py'],
    ['--obd2', './obd2-dashboard.py'],
    ['--edit-media', './edit-media.py'],
    ['--process-report', './process-report.py'],
  ]);
  const localProgram = localPrograms.get(process.argv[2]);
  if (localProgram) {
    const receipts = process.argv[2] === '--receipt-workbook';
    if (receipts && process.argv.length !== 4) {
      console.error('Usage: termux-code --receipt-workbook <directory>');
      process.exitCode = 2;
      return;
    }
    const script = fileURLToPath(new URL(localProgram, import.meta.url));
    const args = receipts ? ['--', process.argv[3]] : process.argv.slice(3);
    const child = spawnSync('python3', [script, ...args], { stdio: 'inherit' });
    if (child.error) console.error(explainError(child.error, { command: 'python3' }));
    process.exitCode = child.status ?? 1;
    return;
  }
  if (process.argv.length === 3 && process.argv[2] === '--brand-studio') {
    try {
      await brandStudio(process.cwd());
    } catch (error) {
      console.error(explainError(error));
      process.exitCode = 1;
    }
    return;
  }
  // Hot-update pre-switch smoke (audit460): version identity plus
  // an offline deterministic stub-provider turn (exact tool parse
  // + read_file dispatch in temp + local lane), bounded, no
  // network/Venice. Internal: spawned by hotReexec before switch.
  if (process.argv.length === 3 && process.argv[2] === '--hot-update-smoke') {
    console.log(await versionString());
    const { runUpdateSmoke, UPDATE_SMOKE_OK } = await import('../lib/update-smoke.mjs');
    const smoke = await runUpdateSmoke();
    if (!smoke.ok) {
      console.error(`hot-update smoke failed: ${smoke.reason}`);
      process.exitCode = 1;
      return;
    }
    console.log(UPDATE_SMOKE_OK);
    return;
  }
  const rawInvocation = process.argv.slice(2);
  const forcedRunSubcommand = rawInvocation[0] === 'run';
  const parseInput = forcedRunSubcommand ? rawInvocation.slice(1) : rawInvocation;
  const args = parseArgs(parseInput);
  if (forcedRunSubcommand || args.detach) {
    args.headless = true;
    if (!args.outputFormat && !args.json) args.outputFormat = 'stream-json';
  }
  const logPhoneAuto = (line, info) => console.log((info?.ok === false ? C.amber : C.dim)('  [phone] ' + line));
  const outputFormat = normalizeOutputFormat(args.outputFormat) || (args.json ? 'json' : args.headless ? 'stream-json' : 'text');
  if (outputFormat !== 'text') args.json = true; // quiet-mode guards use this
  const startupFailure = (code, message, { exitCode = 2, hint, close } = {}) => {
    process.exitCode = exitCode;
    if (args.json) {
      const failure = {
        ok: false,
        answer: null,
        error: { code, message },
        outcome: { status: 'blocked', reason: code, toolResults: 0 },
        completionState: 'not_started',
        completion: { state: 'not_started', label: 'Not started — no work ran', verified: false, unmet: [message], verifiedBy: null },
        unmetRequirements: [message],
      };
      const payload = outputFormat === 'stream-json'
        ? { type: 'result', subtype: 'error', is_error: true, ...failure }
        : failure;
      process.stdout.write(JSON.stringify(payload) + '\n');
    } else {
      console.error(C.red('termux-code: ' + message));
      if (hint) console.error(C.dim('  ' + hint));
    }
    close?.();
  };
  if (args.error) {
    return startupFailure('invalid_arguments', args.error, { hint: 'termux-code --help for usage' });
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.version) {
    console.log(await versionString());
    return;
  }
  if (workspaceOverride || args.cwd) {
    try {
      process.chdir(workspaceOverride || args.cwd);
    } catch (err) {
      const cause = err.code === 'ENOENT' ? 'directory not found'
        : err.code === 'ENOTDIR' ? 'not a directory'
        : err.code === 'EACCES' || err.code === 'EPERM' ? 'permission denied'
        : 'directory could not be opened';
      return startupFailure('invalid_workspace', `cannot use ${JSON.stringify(workspaceOverride || args.cwd)}: ${cause}`);
    }
  }
  approvalMode = approvalModeFor(args);

  if (args.detach && !args.detachChild) {
    if (!args.prompt || args.prompt === '-') {
      return startupFailure('missing_prompt', '--detach needs a task (termux-code run "<task>" --detach)', {
        hint: 'termux-code run "<task>" --headless --detach',
      });
    }
    const runId = newRunId();
    const childArgv = rawInvocation.filter((a) => a !== '--detach' && !String(a).startsWith('--detach=') && a !== '--detach-child');
    if (!childArgv.includes('--headless')) childArgv.push('--headless');
    if (!childArgv.some((a) => a === '--output-format' || String(a).startsWith('--output-format=') || a === '--json')) {
      childArgv.push('--output-format', 'stream-json');
    }
    childArgv.push('--run-id', runId, '--detach-child');
    const rootNow = process.cwd();
    const record = await startDetachedRun({
      root: rootNow,
      binPath: fileURLToPath(import.meta.url),
      argv: childArgv,
      task: args.prompt,
      env: process.env,
      cwd: rootNow,
      sessionId: args.session || args.resumeId || null,
    });
    process.stdout.write(JSON.stringify({ runId: record.id, state: record.state, runDir: runDir(rootNow, record.id), detached: true }) + '\n');
    return;
  }

  if (args.doctor) {
    await autoSetupPhone({ env: process.env, onLine: logPhoneAuto }).catch(() => {});
    const report = await doctorChecks({ root: process.cwd(), env: process.env })
      .catch((err) => ({ rows: [{ level: 'fail', label: `doctor could not run: ${explainError(err)}` }], ok: false }));
    const mark = { ok: C.green('✓'), warn: C.amber('!'), fail: C.red('✗'), skip: C.dim('○') };
    for (const row of report.rows) {
      console.log(`${mark[row.level] || '·'} ${row.label}${row.hint ? `\n    ${C.dim(row.hint)}` : ''}`);
    }
    console.log(`${mark.ok} ${formatBuildLine(await readBuildInfo().catch(() => ({})))}`);
    console.log(`${mark.ok} permissions: auto-approve on (only mode) · all tools available`);
    process.exitCode = report.ok ? 0 : 1;
    return;
  }

  // A piped prompt counts as one-shot too, and -p with no value (or "-p -")
  // reads the prompt from stdin so shell pipelines compose.
  let prompt = args.prompt;
  let promptSource = prompt ? 'argv' : null;
  let promptReceivedChars = prompt ? [...prompt].length : null;
  if (!prompt || prompt === '-') {
    const piped = await readStdin();
    if (piped) {
      prompt = piped.text;
      promptSource = 'stdin';
      promptReceivedChars = [...piped.raw].length;
      approvalMode = approvalModeFor({ ...args, prompt });
    } else if (prompt === '-') {
      return startupFailure('missing_prompt', 'no prompt was provided on stdin.');
    }
  }
  profileLap('prompt-ready');
  const oneShot = Boolean(prompt);
  oneShotActive = oneShot;
  liveStreaming = !oneShot && !args.json && process.stdout.isTTY === true;
  if (args.autopilot && !oneShot) {
    return startupFailure('missing_objective', '--autopilot and --for need an objective.', {
      hint: 'termux-code --for 45m "fix the failing tests"',
    });
  }
  if (outputFormat !== 'text' && !oneShot) {
    return startupFailure('missing_prompt', '--output-format requires -p or a prompt on stdin.', {
      hint: 'echo "summarize this repo" | termux-code -p --output-format stream-json',
    });
  }
  // Keep stdout for the final answer/events only. Progress (including the
  // model spinner, permission notices and tool output) goes to stderr. This
  // runs before the catalogue and MCP load so no startup line leaks.
  const stdoutWrite = (text) => process.stdout.write(String(text).endsWith('\n') ? String(text) : String(text) + '\n');
  let headlessStream = null;
  if (oneShot) {
    console.log = (...parts) => process.stderr.write(parts.map(String).join(' ') + '\n');
    if (outputFormat === 'stream-json') headlessStream = createStreamJson({ write: (line) => process.stdout.write(line + '\n') });
  }
  const runTracking = Boolean(oneShot && (args.headless || args.runId || args.detachChild));
  let activeRunId = args.runId || null;
  if (runTracking) {
    activeRunId = activeRunId || newRunId();
    await createRunRecord({
      root: process.cwd(),
      runId: activeRunId,
      task: prompt,
      cwd: process.cwd(),
      detached: Boolean(args.detachChild || process.env.TERMUX_CODE_DETACHED_RUN),
      sessionId: args.session || args.resumeId || null,
    }).catch(() => null);
  }
  MAX_STEPS = stepBudgetFor({ maxSteps: args.maxSteps ?? args.maxTurns });

  let root = process.cwd();
  const mainRoot = root;
  // D9-lite: one append-only audit trail for this run. For interactive runs
  // a run id is created here so /audit and the run summary always have one.
  activeAuditTrail = createAuditTrail({
    root: mainRoot,
    runId: activeRunId || null,
    home: HOME_DIR,
  });
  // Hot update watcher: poll the installer build stamp in the app
  // dir. A new commit = installer swapped in a new build from
  // another session (or /update). Mid-task: flag it, the turn loop
  // checkpoints at the next step boundary and re-execs resuming.
  // Idle: re-exec right away. Never fights the installer: it only
  // reads the stamp, and re-exec runs the already-swapped app dir.
  {
    const appRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
    const running = await readBuildInfo({ root: appRoot }).catch(() => ({}));
    // Boot-ok: this build reached real startup. Slow-start crash
    // rollback keys off this, not elapsed time alone (phone starts
    // can pass 15s before the prompt). Install layout only.
    if (running.commit && path.basename(appRoot) === 'app') writeBootOk(path.dirname(appRoot), running.commit);
    runningBuildCommit = running.commit || null;
    if (process.env[HOT_UPDATED_ENV]) {
      // Clear only a marker for this booted commit, never a newer
      // failed build's marker, and only after boot-ok above.
      const marker = readFailedMarker(path.dirname(appRoot));
      if (marker && running.commit && sameCommit(marker.commit, running.commit)) clearFailedMarker(path.dirname(appRoot));
      console.log(C.amber(`  ${hotUpdateLine(process.env[HOT_UPDATED_ENV], { resuming: Boolean(process.env[HOT_RESUME_ENV] || oneShot) })}`));
      delete process.env[HOT_UPDATED_ENV];
    }
    hotReexec = (commit, { resume = false } = {}) => {
      // Smoke the new build BEFORE leaving this one: a build that
      // crashes on start used to close the whole session.
      const smokeEnv = { TERMUX_CODE_NO_HOT_UPDATE: '1', VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' };
      for (const k of ['HOME','PATH','PREFIX','TERM','LANG','TMPDIR']) if (process.env[k]) smokeEnv[k] = process.env[k];
      let smoke = spawnSync(process.execPath,
        [path.join(appRoot, 'bin', 'termux-code.mjs'), '--hot-update-smoke'],
        { encoding: 'utf8', timeout: 20_000, cwd: appRoot, env: smokeEnv });
      if (smoke.error?.code === 'ETIMEDOUT') {
        // Slow phone is not a broken build: one longer retry before
        // parking the commit.
        smoke = spawnSync(process.execPath,
          [path.join(appRoot, 'bin', 'termux-code.mjs'), '--hot-update-smoke'],
          { encoding: 'utf8', timeout: 45_000, cwd: appRoot, env: smokeEnv });
      }
      const smokeOut = String(smoke.stdout || '');
      const identityOk = !commit || commit.length < 7 || smokeOut.includes(`build ${String(commit).slice(0, 7)}`);
      if (smoke.status !== 0 || !smokeOut.includes('termux-code') || !smokeOut.includes('hot-update smoke ok') || !identityOk) {
        // Park THIS commit only: poll must not respawn smoke every
        // 3s forever, and a later different build may still switch.
        // Disk rollback too: the bad build is app/ on disk, so the
        // next launch would run it even though this session kept
        // the old code in memory. Swap app-prev back when safe.
        writeFailedMarker(path.dirname(appRoot), commit, smoke.error ? 'smoke timeout' : !identityOk ? 'smoke identity' : `smoke exit ${smoke.status}`);
        const rolledBack = rollbackAppDirs({ appRoot, failedCommit: commit, runningCommit: running.commit });
        if (hotSmokeFailedBuild !== commit) {
          console.log(C.amber('  ' + hotRollbackLine({ failedCommit: commit, prevCommit: running.commit, rolledBack,
            reason: smoke.error ? 'timeout' : !identityOk ? 'wrong build identity' : `exit ${smoke.status}` })));
        }
        hotSmokeFailedBuild = commit;
        hotPendingBuild = null;
        return;
      }
      const { args: nextArgs, queuedResume } = hotReexecArgs(process.argv.slice(2), {
        resumePrompt: resume ? 'continue' : '',
      });
      const env = hotSwitchEnv(process.env, commit);
      if (resume && queuedResume) env[HOT_RESUME_ENV] = queuedResume;
      else delete env[HOT_RESUME_ENV];
      // Same session across the switch: without this the new process
      // minted a fresh session and orphaned the task checkpoint.
      if (currentSessionId) env.TERMUX_CODE_SESSION_ID = currentSessionId;
      const startedAt = Date.now();
      const bootOkBefore = readBootOk(path.dirname(appRoot));
      const child = spawnSync(process.execPath,
        [path.join(appRoot, 'bin', 'termux-code.mjs'), ...nextArgs],
        { stdio: 'inherit', cwd: mainRoot, env });
      const elapsedMs = Date.now() - startedAt;
      const bootOkAfter = readBootOk(path.dirname(appRoot));
      // Fresh boot-ok only: a stale marker from an earlier run of
      // the same commit must not mask a crash-before-boot now.
      const freshBootOk = bootOkAfter && (bootOkAfter.at !== bootOkBefore?.at || bootOkAfter.pid !== bootOkBefore?.pid)
        ? bootOkAfter.commit : null;
      if (crashedBeforeBoot({ status: child.status, signal: child.signal, elapsedMs, commit, bootOkCommit: freshBootOk }) &&
          !process.env.TERMUX_CODE_HOT_ROLLED_BACK) {
        // Transactional rollback: installer keeps the previous build
        // at app-prev; swap it back and resume on the known-good one.
        try {
          writeFailedMarker(path.dirname(appRoot), commit, 'crash-fast');
          if (rollbackAppDirs({ appRoot, failedCommit: commit, runningCommit: running.commit })) {
            writeCrashJournal({ kind: 'hot_update_crash', workspace: mainRoot, sessionId: currentSessionId, build: commit });
            delete env[HOT_UPDATED_ENV];
            console.log(C.amber('  New build crashed on start, went back to the previous build and continuing.'));
            const retry = spawnSync(process.execPath,
              [path.join(appRoot, 'bin', 'termux-code.mjs'), ...nextArgs],
              { stdio: 'inherit', cwd: mainRoot, env: { ...env, TERMUX_CODE_HOT_ROLLED_BACK: '1', TERMUX_CODE_NO_HOT_UPDATE: '1' } });
            process.exit(retry.status ?? 1);
          }
        } catch { /* rollback best effort; exit code below stands */ }
      }
      process.exit(child.status ?? 1);
    };
    if (running.commit && process.env.TERMUX_CODE_NO_HOT_UPDATE !== '1') {
      const timer = setInterval(async () => {
        if (hotPendingBuild || hotPollInFlight || updateInFlight) return;
        hotPollInFlight = true;
        try {
          const stamp = await fs.readFile(path.join(appRoot, BUILD_INFO_FILE), 'utf8');
          const target = hotUpdateTarget(running.commit, stamp);
          if (!target) return;
          const marker = readFailedMarker(path.dirname(appRoot));
          if (marker && sameCommit(target, marker.commit)) { hotSmokeFailedBuild = target; return; }
          if (target === hotSmokeFailedBuild) return;
          if (!shouldAttemptHotSwitch({ target, failedCommit: hotSmokeFailedBuild, env: process.env })) {
            if (!hotCapNoted) {
              hotCapNoted = true;
              console.log(C.amber('  Update is on disk. Restart termux-code to use it.'));
            }
            return;
          }
          hotPendingBuild = target;
          if (hotTaskDepth === 0) {
            hotReexec(target, { resume: false });
          }
        } catch { /* stamp mid-swap: next poll sees it whole */ }
        finally { hotPollInFlight = false; }
      }, HOT_POLL_MS);
      timer.unref?.();
    }
  }
  const cfg = await loadConfig();
  // Proxy: user-supplied only (config file, then TERMUX_CODE_PROXY /
  // HTTPS_PROXY / HTTP_PROXY). The runtime is process-wide, so web and
  // model calls route through it whenever it applies; direct fetch is
  // the behaviour when no proxy is configured.
  const proxyRuntime = ProxyRuntime.fromJSON(cfg.proxy, {
    env: process.env,
    onChange: async () => {
      cfg.proxy = proxyRuntime.toJSON();
      await saveConfig(cfg).catch(() => {});
    },
  });
  setProxyRuntime(proxyRuntime);
  setDefaultFetch(proxyFetch);
  // Untrackable mode: --untrackable > TERMUX_CODE_UNTRACKABLE > config.
  // Identifier stripping is always on regardless; this mode adds
  // fail-closed routing, no cookies, and a random device identity.
  setUntrackable(args.untrackable === true || untrackableFromEnv(process.env) || cfg.untrackable === true);
  // Tor in the same session: untrackable persisted on auto-starts Tor
  // here before any covered call, unless a user proxy wins. No
  // separate terminal, fail-closed while it bootstraps.
  const torManager = getTorManager({
    onProgress: (message) => console.log(C.dim('  [tor] ' + message)),
  });
  const inSessionLines = () => sessionChildrenStatusLines({
    tor: torManager.statusLine(),
    recon: reconSessionLine(),
  });
  if (isUntrackable()) {
    await torManager.ensure(proxyRuntime).catch((err) => {
      logFailureDetail(process.cwd(), 'tor-start', err);
      return { ok: false, message: safeFailureLine(err, { action: 'Tor could not start' }) };
    });
    for (const line of untrackableStatusLines(proxyRuntime, inSessionLines())) {
      console.log((line.includes('NOT hidden') ? C.amber : C.dim)('  ' + line));
    }
    console.log('');
  }
  const proxyEnvProblem = proxyEnvError(process.env);
  if (proxyEnvProblem) console.log(C.amber(`  [proxy] env proxy ignored: ${proxyEnvProblem}\n`));
  // Always-on: a configured proxy is enabled at every startup, and a
  // saved local forward proxy is respawned if it died (reboot, kill).
  const localProxy = await ensureLocalProxy(proxyRuntime).catch((err) => {
    logFailureDetail(process.cwd(), 'local-proxy', err);
    return { ok: false, reason: safeFailureLine(err, { action: 'Local proxy could not start' }) };
  });
  if (proxyRuntime.configured() && proxyRuntime.enabled && localProxy && localProxy.ok === false) {
    console.log(C.amber(`  [proxy] local proxy could not start: ${localProxy.reason}. ${proxyRuntime.require ? 'Require mode: calls will stop, not go direct.' : 'Calls will fall back direct with a warning.'}\n`));
  }
  if (proxyRuntime.configured()) {
    cfg.proxy = proxyRuntime.toJSON();
    await saveConfig(cfg).catch(() => {});
    console.log(C.dim('  ' + proxyRuntime.describe().split('\n')[0] + '\n'));
  } else {
    console.log(C.dim(`  proxy: OFF, not configured. Setup: ${PROXY_SETUP_LINE}\n`));
  }
  // Worktree mode is opt-in and runs before project config or MCP startup:
  // every path below (memory, hooks, checkpoints, sessions) must describe the
  // experiment checkout, not the main tree. The branch is named after the
  // session and the path is shown so it can be cleaned up later.
  const wt = worktreeSettings(cfg);
  const wantWorktree = (wt.enabled || args.worktree) && !args.noWorktree;
  let worktreeSessionId = args.session || args.resumeId || null;
  let worktreeInfo = null;
  if (wantWorktree) {
    if (!worktreeSessionId) worktreeSessionId = randomUUID().slice(0, 8);
    worktreeInfo = await createWorktree({ root, sessionId: worktreeSessionId, dir: wt.dir }).catch((err) => ({
      ok: false, reason: 'worktree_failed', message: safeFailureLine(err, { action: 'Worktree mode could not start' }),
    }));
    if (worktreeInfo.ok) {
      process.chdir(worktreeInfo.path);
      root = worktreeInfo.path;
      worktreeInfo.repo = worktreeInfo.repo || mainRoot;
      console.log(C.dim(`  [worktree] ${worktreeInfo.reused ? 'using' : 'created'} ${worktreeInfo.path}` + (worktreeInfo.branch ? ` on ${worktreeInfo.branch}` : '')));
    } else {
      // Never fall back to the main checkout when the user asked for
      // isolation: a failed worktree must stop the run, not silently edit
      // the tree the experiment was meant to avoid.
      return startupFailure('worktree_failed', 'worktree mode could not start: ' + worktreeInfo.message, {
        hint: 'Use --no-worktree to run in the current checkout.',
      });
    }
  }
  const initialDirty = await dirtyFiles(root).catch(() => new Set());
  const initialHead = await gitHead(root).catch(() => null);
  // Auto-approve is the only mode. A legacy --ask / --permission-mode /
  // saved setting is noted as ignored and the run carries on; explicit
  // deny rules still load and win.
  const permissionSettings = await loadPermissionSettings(root, { config: cfg }).catch(() => ({
    mode: null, allow: [], deny: [], errors: [], sources: [],
  }));
  const modeResolution = resolvePermissionMode({
    explicit: args.permissionMode,
    configMode: permissionSettings.mode,
    yes: args.yes,
    ask: args.ask,
  });
  permissionMode = 'bypass';
  approvalMode = 'allow';
  const permLog = (line) => (args.json ? console.error(line) : console.log(line));
  permissionAllow = permissionSettings.allow || [];
  permissionDeny = permissionSettings.deny || [];
  permissionSources = permissionSettings.errors || [];
  approvalMode = 'allow';
  // The posture is never hidden: banner at startup, auto-approve on
  // in the status line for the whole session.
  permLog(C.amber('  ' + permissionModeNotice('bypass') + '\n'));
  const ignoredMode = args.ignoredModeRequest || modeResolution.ignoredLegacyMode;
  if (ignoredMode) {
    permLog(C.dim(`  [permission] "${ignoredMode}" ignored: auto-approve is the only mode, so nothing asks and nothing is read-only.`));
  }
  for (const e of permissionSettings.errors || []) permLog(C.amber('  [permission] ' + e));
  // --approve-commands: shell commands run without asking for this run.
  // Session-only; it never writes to the saved config.
  if (args.approveCommands) {
    applyApproveCommands(true);
    permLog(C.amber('  ' + approveCommandsNotice() + '\n'));
  }
  // One policy for the whole session: CLI --timeout, then env vars, then the
  // config file, then the phone-friendly defaults (lib/timeouts.mjs).
  const timeouts = resolveTimeouts(process.env, cfg.timeouts, args.timeout ?? null, args.providerWait, args.outageWait);
  // Live narration is on by default: Rocket asked to see what the CLI is
  // doing while it works. --quiet, /quiet, config quiet/narration, or
  // TERMUX_CODE_NARRATION=off turns it down. Status always goes to stderr,
  // so JSON and stream-json stdout stay parseable.
  let quietMode = !narrationEnabled({ quiet: args.quiet, config: cfg, env: process.env });
  const narration = createNarration({
    enabled: !quietMode,
    heartbeatMs: timeouts.heartbeatMs ?? 15_000,
  });
  narration.setClean?.(cleanScreenEnabled({ compactProgress: true, verbose: args.verbose === true, debugTools: args.debugTools === true }));
  const rewindSettings = checkpointSettings(cfg);

  // Per-tool permissions: saved rules from config, then --allow-tools /
  // --deny-tools for this run only (a flag beats a saved rule, and neither
  // flag is persisted). A bad tool name fails fast instead of running with
  // a rule that never matches.
  toolRules = { ...(cfg.toolPermissions || {}) };
  for (const [flag, rule] of [['--allow-tools', 'allow'], ['--deny-tools', 'deny']]) {
    const csv = flag === '--allow-tools' ? args.allowTools : args.denyTools;
    if (!csv) continue;
    let names;
    try {
      names = parseToolList(csv);
    } catch (e) {
      return startupFailure('invalid_tool_rule', `${flag}: ${safeFailureLine(e, { action: 'invalid rule' })}`);
    }
    for (const name of names) toolRules[name] = rule;
  }
  if (args.allowedTools) {
    try {
      allowedToolsRun = parseToolList(args.allowedTools);
    } catch (e) {
      return startupFailure('invalid_tool_rule', `--allowed-tools: ${safeFailureLine(e, { action: 'invalid list' })}`);
    }
  }
  // Crazy-fast deterministic lane (J 2026-12-23: big crazy tasks,
  // half as fast). Profile: provider catalogue load was ~2.2s of
  // a ~5.5s one-shot swarm build, and the lane needs zero models.
  // A one-shot prompt a deterministic lane will own runs here,
  // before MCP/catalogue/session startup. Same gates as the turn
  // path: explicit deny rules and tool rules still win, slash
  // commands, resume/session, autopilot, headless/run-tracked and
  // JSON runs keep the normal path. On any lane miss or failure
  // startup continues exactly as before.
  if (oneShot && outputFormat === 'text' && !args.json && !args.autopilot &&
      !args.resume && !args.continue && !args.session && !runTracking &&
      !String(prompt).trimStart().startsWith('/')) {
    const earlyBlocked = (name) => {
      if (allowedToolsRun && !toolAllowed({ name: 'this run', tools: allowedToolsRun }, name)) return true;
      return evaluatePermission({
        mode: 'bypass', allow: permissionAllow, deny: permissionDeny,
        toolRules, name, args: {}, isTTY: false,
      }).decision === 'deny';
    };
    if (!earlyBlocked('write_file') && !earlyBlocked('run_tests')) {
      const started = Date.now();
      let earlyOut = null;
      // Checkpoint BEFORE the lane: kill mid-swarm/money/big-build
      // used to lose the task entirely (lane ran before any session
      // or checkpoint existed). Never overwrite a parked different
      // task; lane success clears only the record written here, a
      // lane miss leaves it for the normal turn to own/conclude.
      let earlyCheckpointWritten = false;
      let earlyPreExisting = false;
      let earlyPromptHash = null;
      try {
        // Unsaved slot and relating record are different things: a
        // relating record in a session slot must not license
        // overwriting a different task in unsaved, a different
        // parked hash must never be cleared by this lane's Done,
        // and a rich relating record must not downgrade to a bare
        // snapshot. Writing relocates a different unsaved task to
        // its parked hash slot (lib/task-checkpoint.mjs).
        const unsaved = await readTaskCheckpoint(root, null).catch(() => null);
        const relating = (await listOpenCheckpoints(root).catch(() => []))
          .find((r) => checkpointRelates(r, prompt)) || null;
        earlyPreExisting = Boolean(unsaved && checkpointRelates(unsaved, prompt));
        const progress = createTaskProgress(prompt);
        if (progress.coding || progress.outputFile
            || isMoneyReportTask(prompt) || isMoneyActionTask(prompt)) {
          const snap = checkpointSnapshot(progress, {
            prompt: relating?.prompt || prompt,
            promptHash: relating?.promptHash || null,
            promptPath: relating?.promptPath ?? null,
            sessionId: null, stopReason: 'early_lane',
            plan: relating?.plan ?? [], modules: relating?.modules ?? [],
            changedFiles: relating?.changedFiles ?? [], checks: relating?.checks ?? [],
            parkedRoutes: relating?.parkedRoutes ?? [], unverified: relating?.unverified ?? null,
            hordeJobs: relating?.hordeJobs || [], partial: relating?.partial || null,
            failurePacket: relating?.failurePacket || null,
            buildState: relating?.buildState || null,
            externalEffects: relating?.externalEffects || [],
          });
          earlyPromptHash = snap.promptHash;
          earlyCheckpointWritten = Boolean(await writeTaskCheckpoint(root, snap));
        }
      } catch { /* checkpoint best effort, lane still runs */ }
      try {
        // Business money first: invoice/subscription/pipeline/CC
        // guards are exact-cents local work; startup catalogue/MCP
        // must not tax a 12ms invoice with ~13s (money bench).
        const { runBusinessMoneyLane } = await import('../lib/business-money-lane.mjs');
        earlyOut = runBusinessMoneyLane(root, prompt);
        if (!earlyOut) {
          const { parseCcIntent, runCcScript, ownerTxFromPrompt, ownerCandidateHandleFromPrompt } = await import('../lib/cc-script.mjs');
          const ccIntent = parseCcIntent(String(prompt).split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0]);
          if (ccIntent) {
            const out = ccIntent.ambiguous || ccIntent.needsAmount
              ? { ok: false, error: ccIntent.ask || 'Ask before quoting: state one coin and one exact CAD amount (USD is not silently CAD). Nothing was quoted or guessed.' }
              : await runCcScript(ccIntent, { ownerConfirmation: process.env.TERMUX_CODE_CC_LIVE_CONFIRM ?? null, userPrompt: prompt, verifyTx: ownerTxFromPrompt(prompt), candidateHandle: ownerCandidateHandleFromPrompt(prompt) });
            const answer = out.ok
              ? `${out.text}${out.landing ? `\nLanding: ${JSON.stringify(out.landing)}` : ''}${out.receipt ? `\nReceipt logged: ${JSON.stringify(out.receipt)}` : ''}${out.duplicate ? '\nDuplicate tx: receipt already logged, not twice.' : ''}\ncheckpoint: ${out.checkpoint} · ${out.plan.mode === 'real' ? 'REAL, stopped at your tap' : 'DRY RUN, say real run for live checkout prep'}`
              : out.text && out.landing ? out.text
          : `CC script could not quote live: ${safeFailureLine(out.error)} No numbers guessed; retry in a minute.`;
            const ccFile = /\b(?:in|to|into)\s+`?([\w./-]+\.md)`?/i.exec(prompt)?.[1];
            if (ccFile && !ccFile.includes('..')) {
              const dest = path.join(root, ccFile);
              await fs.mkdir(path.dirname(dest), { recursive: true });
              await fs.writeFile(dest, `${answer}\n`);
            }
            earlyOut = out.ok
              ? { answer: `Done: CC-to-crypto ${out.plan.mode === 'real' ? 'REAL run prepared to your tap' : 'dry-run plan'} quoted live${ccFile ? ` and written to ${ccFile}` : ''}.\n${answer}\nNot done yet: checkout, bank/KYC/confirm/signing taps are yours.\nNext: review exact received amount, then tap through official checkout.`, files: ccFile ? [ccFile] : [] }
              : { answer: `Not done yet: ${answer}\nNext: answer the ask above, then re-run. Nothing was quoted or guessed.`, files: [] };
          }
        }
        if (!earlyOut) {
          const { runBigTaskLane } = await import('../lib/big-task-lane.mjs');
          const bigOut = await runBigTaskLane(root, prompt);
          earlyOut = bigOut && !bigOut.partial ? bigOut : null;
        }
        if (!earlyOut) {
          const { runSwarmLane } = await import('../lib/swarm-lane.mjs');
          earlyOut = await runSwarmLane(root, prompt);
        }
      } catch { earlyOut = null; }
      if (!earlyOut && earlyCheckpointWritten && !earlyPreExisting) {
        // Lane miss: normal turn owns checkpointing from here. A
        // fresh early record left behind made the turn a resumed
        // coding task that could never conclude on model_answer.
        await clearTaskCheckpoint(root, null).catch(() => {});
      }
      if (earlyOut) {
        if (/^Done:/m.test(earlyOut.answer || '')) {
          if (earlyCheckpointWritten) await clearTaskCheckpoint(root, null).catch(() => {});
          if (earlyPromptHash) await clearCheckpointsByPromptHash(root, earlyPromptHash).catch(() => {});
        }
        profileLap('early-lane-done');
        stdoutWrite(`${earlyOut.answer}\n\nelapsed ${Date.now() - started}ms`);
        return;
      }
    }
  }
  let reconActiveOverride = null; // /recon active on|off, explicit either way
  // Auto-approve default covers active recon too; an explicit
  // /recon active off (or recon disabled in config) still wins.
  const reconActiveNow = () => !cfg.reconDisabled && (reconActiveOverride ?? true);
  const currentRecon = () => discoverReconSettings(cfg);

  // Nothing recon-related happens at launch: no probe, no fetch, no service
  // to start. Rocket's rule: the first recon call installs ReconAnything
  // from git in the background while the built-in plugins answer now, and
  // later calls use the full backend. /recon start is the foreground form.
  // Health memo and started-scan ledger for this session: a security chat
  // should not re-probe the backend or re-start the same scan every turn.
  const reconSession = createReconSessionState();
  // Non-blocking ensure for a model turn: visibly kick the background
  // install/start (progress lines, setup log) and return its state at once.
  // TERMUX_CODE_RECON_INSTALL=0 is honoured inside the service.
  const ensureLocalRecon = async () => {
    if (cfg.reconDisabled) return { ok: false, started: false, message: 'ReconAnything is disabled in config.' };
    return ensureReconBackendInBackground(cfg, process.env, {
      onProgress: (message) => console.log(C.dim('  [recon] ' + message)),
      onDone: async (result) => {
        if (result?.ok && result.url && cfg.reconApiUrl !== result.url) {
          cfg.reconApiUrl = result.url;
          reconSession.health = null;
          reconSession.backendEnsure = null;
          await saveConfig(cfg).catch(() => {});
        }
        if (result?.message) console.log(C.dim('  [recon] ' + result.message));
      },
    });
  };

  // Bro (Jay's uncensored gateway) comes from ~/.termux-code/config.json
  // — set by the installer (TERMUX_CODE_BRO_URL / TERMUX_CODE_BRO_CODE)
  // or by /bro and /bro-code inside the CLI — and feeds the same env
  // vars the provider registry reads (BRO_BASE_URL, BRO_ACCESS_CODE).
  // A real env var always wins over the config file, and the code is
  // never printed anywhere: /bro-code with no argument only says
  // whether one is set.
  if (cfg.broBaseUrl && !process.env.BRO_BASE_URL) process.env.BRO_BASE_URL = cfg.broBaseUrl;
  if (cfg.broAccessCode && !process.env.BRO_ACCESS_CODE) process.env.BRO_ACCESS_CODE = cfg.broAccessCode;
  // Keys saved with /key live in config.json and are applied before the
  // catalogue loads, so a pasted key switches its provider on in the same
  // session. A real environment variable always wins over the file.
  // Cost policy belongs to the launcher, not saved provider credentials.
  const freeOnly = args.freeOnly || process.env.TERMUX_CODE_FREE_ONLY === '1';
  const allModels = args.allModels === true || process.env.TERMUX_CODE_ALL_MODELS === '1';
  for (const [name, value] of Object.entries(cfg.keys || {})) {
    if (name === 'TERMUX_CODE_FREE_ONLY') continue;
    if (typeof value === 'string' && value && !process.env[name]) process.env[name] = value;
  }

  // MCP servers: a project's .mcp.json plus mcpServers in the CLI config,
  // each { url, headers? }. Connected once at startup; a server that is down
  // is named once and skipped rather than stopping the CLI.
  // Settings-shaped MCP config: ~/.termux-code/settings.json and
  // .termux-code/settings.json (project wins), plus legacy .mcp.json and the
  // old saved config. Stdio and HTTP/SSE entries are both handled.
  profileLap('before-mcp');
  const mcpLoaded = await loadMcpSettings(root, { config: cfg.mcpServers || {} })
    .catch(() => ({ servers: {}, meta: { errors: [], counts: { servers: 0 }, userFile: '', projectFile: '' } }));
  let mcpConfig = mcpLoaded.servers;
  let mcpMeta = mcpLoaded.meta;
  let mcpProjectState = await readMcpProjectState(root).catch(() => ({ version: 1, servers: {} }));
  mcpConfig = applyMcpProjectState(mcpConfig, mcpProjectState);
  const mcpCount = Object.keys(mcpConfig).length;
  if (mcpCount) narration.start('Connecting MCP servers', `${mcpCount} configured`);
  const mcpServers = mcpCount
    ? await connectAll(mcpConfig, { policy: timeouts }).catch(() => []).finally(() => narration.stop())
    : [];
  // `let`, not `const`: /mcp add/remove/reload rebuilds these in place so
  // the next turn — and the sub-agent runner, which holds the same array
  // reference — sees the new servers without a restart.
  let mcpLive = mcpServers.filter((s) => s.ready && !s.disabled);
  let mcpToolsOAI = mcpToolsForOpenAI(mcpLive, { docFormat: true });
  let mcpToolsAnthropic = mcpToolsForAnthropic(mcpLive, { docFormat: true });
  // D8: full MCP schemas stay deferred. The system prompt carries only the
  // short index; search_tools (or a direct call) marks a tool loaded.
  const mcpLoadedTools = new Set();
  const loadedMcpTools = (list) => list.filter((t) => mcpLoadedTools.has(t.function?.name || t.name));
  const rebuildMcpTools = () => {
    mcpLive = mcpServers.filter((s) => s.ready && !s.disabled);
    mcpToolsOAI = mcpToolsForOpenAI(mcpLive, { docFormat: true });
    mcpToolsAnthropic = mcpToolsForAnthropic(mcpLive, { docFormat: true });
  };
  /** Reconnect every configured server, replacing the live array in place. */
  const refreshMcpLive = async (config = mcpConfig) => {
    for (const s of mcpServers) { try { await s.close?.(); } catch { /* best effort */ } }
    const effective = applyMcpProjectState(config, mcpProjectState);
    const fresh = await connectAll(effective, { policy: timeouts }).catch(() => []);
    mcpServers.splice(0, mcpServers.length, ...fresh);
    rebuildMcpTools();
    return fresh;
  };
  if (mcpServers.length && !(args.json && oneShot)) {
    console.log(C.dim('  [mcp] ' + formatMcpStatus(mcpServers).map((l) => l.trim()).join(' · ') + '\n'));
    for (const e of mcpMeta.errors || []) console.log(C.amber('  [mcp] ' + e + '\n'));
  }

  // The input interface is created BEFORE the catalogue loads: piped stdin
  // can reach EOF during the load, and an interface created after that never
  // sees the buffered lines (live 2026-12-02: piped "/init" + "/exit" were
  // lost during the ~4s "Loading models" spinner). Attaching here queues
  // them in readline until the first question() asks.
  // Messages typed while a task runs queue here and send, in order, when
  // it finishes (lib/message-queue.mjs). queueCaptureActive is true only
  // while a turn/autopilot run owns the screen; typed lines outside it
  // (readline path) buffer in pendingTypedLines for the next prompt.
  const messageQueue = new MessageQueue();
  // The running turn's live work-status tracker, for /status typed
  // mid-task (prints the same snapshot the status block shows).
  let activeWorkStatus = null;
  const hotResumePrompt = process.env[HOT_RESUME_ENV] || '';
  const supervisorResume = Boolean(process.env[RESUME_ENV]);
  if (hotResumePrompt) {
    messageQueue.push(hotResumePrompt);
    delete process.env[HOT_RESUME_ENV];
  }
  if (supervisorResume) {
    if (!messageQueue.size) messageQueue.push('continue');
    delete process.env[RESUME_ENV];
  }
  const persistQueue = () => { saveQueue(root, messageQueue, { sessionId: currentSessionId }).catch(() => {}); };
  // Quiet start (2026-12-21): a normal launch queues nothing and restores no
  // old queue items. Only a mid-task hot-update re-exec keeps live follow-ups;
  // a stale queue.json is archived and an unfinished checkpoint prints one
  // short notice so the owner chooses to resume.
  const quietStart = await prepareQuietStartup({
    root, queue: messageQueue,
    hotResume: Boolean(hotResumePrompt), supervisorResume,
  });
  if (quietStart.notice) {
    const crash = readCrashJournal();
    if (crash && (!crash.workspace || crash.workspace === root)) {
      console.log(C.amber('  ' + crashNoticeLine(crash, { resuming: false })));
      clearCrashJournal();
    } else {
      console.log(C.amber('  [session] ' + quietStart.notice));
    }
  }
  let queueCaptureActive = false;
  let queueInterruptRequested = false;
  let queueHintShown = false;
  const pendingTypedLines = [];
  const terminalEditor = !oneShot && process.stdin.isTTY === true && process.stdout.isTTY === true;
  const rl = oneShot
    ? quietIo()
    : terminalEditor
      ? createLineEditor({ root, history: [], gateStreams: [process.stdout, process.stderr] })
      : readline.createInterface({ input: process.stdin, output: process.stdout });
  if (!oneShot && !terminalEditor) {
    // readline emits a 'line' for every line typed while no question is
    // pending (a permission question still gets its own answer directly).
    // During a task that is exactly a queued message; at other times it is
    // type-ahead for the next prompt, which used to be silently lost.
    rl.on('line', (line) => {
      if (queueCaptureActive) handleQueuedText(line);
      else if (!process.stdin.isTTY) pendingTypedLines.push(line);
    });
  }
  vaultRl = rl;
  if (!oneShot) await loadHistory(rl);

  profileLap('after-mcp-queue');
  const projectConfig = await loadProjectConfig(root);
  // Custom slash commands and named sub-agents are loaded once per process
  // from the user dir and the project dir (project wins for the same name).
  const builtinCommandNames = HELP.map(([cmd]) => String(cmd).trim().split(/\s+/)[0].replace(/^\//, '')).filter(Boolean);
  const mcpPromptRegistration = collectMcpPromptCommands(mcpServers, builtinCommandNames);
  if (!args.json) for (const r of mcpPromptRegistration.rejected) console.log(C.amber('  [mcp] ' + r.note));
  let customCommands = [];
  let rejectedCommands = [];
  const initialCommands = await loadCommands(root, { reserved: builtinCommandNames, home: HOME_DIR });
  customCommands = initialCommands.commands;
  rejectedCommands = initialCommands.rejected;
  const startupWarnings = new Set();
  for (const w of initialCommands.warnings || []) startupWarnings.add(String(w));
  const { agents: namedAgents, rejected: rejectedAgents } = await loadAgents(root, { home: HOME_DIR });
  let hooksReport = await loadHooksReport(root, { home: HOME_DIR });
  const skillStartup = await listSkillsReport(root, { home: HOME_DIR });
  for (const w of skillStartup.warnings || []) startupWarnings.add(String(w));
  const pluginStartup = await listPlugins(root, { home: HOME_DIR });
  for (const w of pluginStartup.warnings || []) startupWarnings.add(String(w));
  if (!args.json) for (const w of startupWarnings) console.log(C.amber('  [startup] ' + w));
  profileLap('after-commands-agents-skills');
  let memory = await loadMemoryHierarchy(root, { home: HOME_DIR });
  let memoryV2 = await loadMemoryV2(root, { home: HOME_DIR });
  const memoryState = createMemoryState(root, memory.files.map((f) => f.path));
  // The task tool's description enumerates the agents, so the main model can
  // choose one itself instead of the user having to name it every time.
  const taskSchema = TOOL_SCHEMA.find((t) => t.name === 'task');
  if (taskSchema) taskSchema.description = agentTaskDescription(namedAgents);
  let taskManager = null;
  const spawnAgent = async (prompt, context = '', agentName = null, opts = {}) => {
    const resolved = resolveSpawnAgent(namedAgents, agentName);
    if (resolved.error) return resolved.error;
    // Audit 478: capture THIS turn's Venice guest scope at spawn.
    // A background job executing after the next user turn begins
    // must not steal/burn that turn's one guest call.
    const guestAttempted = turnGuestAttempted;
    if ((opts.background === true || resolved.def?.background === true) && taskManager) {
      const started = taskManager.start({ prompt, context, agent: resolved.def?.name || null, guestAttempted });
      return `Started background sub-agent task ${started.id}${started.agent ? ` (${started.agent})` : ''}. Result arrives later; /tasks lists it.`;
    }
    return runSubagent(prompt, context, resolved.def,
      { ...(opts.worktreePath ? { worktreePath: opts.worktreePath } : {}), guestAttempted });
  };

  profileLap('before-catalogue');
  const lazyCatalogue = shouldLazyCatalogue({
    oneShot, argsModel: args.model, savedModelId: cfg.modelId, json: args.json,
  });
  let models;
  let catalogueLoadedAt;
  if (lazyCatalogue) {
    // Seat on the sync registry, prompt shows now, live catalogue
    // refreshes in the background below (catalogueLoadedAt = 0 makes
    // the first model call / /model await it if it is still running).
    models = seedCatalogue(freeOnly, allModels);
    catalogueLoadedAt = 0;
  } else {
    narration.start(args.verbose ? 'Loading models' : 'Getting ready', args.verbose ? 'checking provider catalogues' : '');
    models = await loadCatalogue(cfg, freeOnly, allModels).finally(() => narration.stop());
    catalogueLoadedAt = Date.now();
  }
  if (!args.json && getVeniceGuestBuildStatus()?.oldBuild) {
    console.log(C.dim('  ' + veniceWorkerDeployLine()));
  }
  if (freeOnly && !(args.json && oneShot)) console.log(C.dim('  [cost] Free-only mode: paid/unknown routes and opaque gateways disabled. Provider limits still apply.'));

  // A saved /model choice wins, but only while it is still uncensored: a
  // config written before the policy tightened (or by hand) must not keep
  // an aligned model in the seat.
  const savedModel = models.find((m) => m.id === cfg.modelId && m.source === cfg.modelSource &&
    (!cfg.modelProvider || m.provider === cfg.modelProvider) && !m.disabled && isUncensoredModel(m));
  let model = savedModel || defaultModel(models);
  // A manual model choice (--model, or a saved /model pick) always wins
  // over task-based routing: routing only ever reorders the chain while
  // the seat is the default model. Flipped again by the /model command.
  let modelManuallyChosen = Boolean(savedModel);

  // --model wins over the saved /model choice when it names something real;
  // a typo must fail loudly instead of quietly running on another model.
  if (args.model) {
    const chosen = pickModel(models, args.model);
    if (!chosen) {
      const near = modelPinSuggestions(models, args.model);
      return startupFailure('model_not_found', `no model matches ${JSON.stringify(args.model)}; no other model was substituted.`, {
        hint: near.length
          ? `Near matches: ${near.map((m) => `${m.provider}/${m.id} (${m.label || m.provider})`).join('; ')}. Pin one of those, or omit --model.`
          : 'No near matches in the current catalogue. Check the model name, run /models, or omit --model.',
        close: () => rl.close(),
      });
    }
    model = chosen;
    modelManuallyChosen = true;
  }

  if (!model) {
    return startupFailure('no_models', 'No model is available to start a task.', {
      exitCode: 1,
      hint: 'Check your connection and configured provider settings.',
      close: () => rl.close(),
    });
  }

  // The catalogue is a snapshot: Horde eta/workers move in minutes, so
  // a session open all evening must not walk the startup list forever.
  // Refresh it once it is older than the TTL (before a turn, before
  // /model(s), at each provider step, and between outage re-walks).
  // The merge never shrinks the chain on a flaky fetch and never
  // moves a manual pin; see lib/catalogue-refresh.mjs.
  let catalogueRefreshInFlight = null;
  // Persisted route health loads later in startup; the refresh
  // closure reads it through this ref for latency-p50 seat scoring
  // (audit 475) without a TDZ on the const below.
  let routeHealthForCatalogue = null;
  const applyCatalogueMerge = (merged) => {
    if (!merged.refreshed) return false;
    models = merged.models;
    model = merged.seat;
    // Audit 475: a demotion swap clears the manual flag and says
    // so — the substitute must not inherit strict-pin locking.
    if (merged.manualCleared) {
      modelManuallyChosen = false;
      const swap = merged.seatSwap;
      console.log(C.dim(`  [model] pinned ${swap?.from || 'model'} ${swap?.reason || 'demoted'}; seating ${swap?.to || 'the best live route'} instead. Pin cleared — /model to pick again.`));
    }
    return true;
  };
  const refreshCatalogueIfStale = async () => {
    if (!isCatalogueStale(catalogueLoadedAt, Date.now(), catalogueTtlMs())) return false;
    if (catalogueRefreshInFlight) return catalogueRefreshInFlight;
    catalogueRefreshInFlight = (async () => {
      try {
        const fresh = await loadCatalogue(cfg, freeOnly, allModels);
        const merged = mergeCatalogueRefresh({
          current: models, fresh, seat: model,
          manual: modelManuallyChosen, pickDefault: defaultModel,
          latencyP50For: (m) => routeHealthForCatalogue?.latencyP50Ms?.(`${m.provider}/${String(m.id).trim()}`),
        });
        applyCatalogueMerge(merged);
        return merged.refreshed;
      } catch {
        return false;
      } finally {
        // Even a failed or empty refresh counts as an attempt: with
        // the network down, retrying the fetch on every turn would
        // tax every turn for the same answer.
        catalogueLoadedAt = Date.now();
        catalogueRefreshInFlight = null;
      }
    })();
    return catalogueRefreshInFlight;
  };

  if (lazyCatalogue && !oneShot) {
    // Background live refresh; never blocks the prompt. A manual pick
    // made before it lands is protected by the merge rules. One-shot
    // skips it: the fetch socket held process exit ~8s after a
    // deterministic lane already answered (money bench 2026-12-23),
    // and the first model call awaits the refresh when needed.
    refreshCatalogueIfStale().catch(() => {});
  }
  profileLap('after-catalogue');
  const store = new SessionStore(SESSIONS_DIR, { workspace: root });
  const printRelated = async (topic, currentId, showEmpty = false) => {
    try {
      const matches = await store.related(topic, root, currentId);
      for (const { id, title } of matches) {
        console.log(C.dim(`  [related chat] ${title} · /session ${id}`));
      }
      if (!matches.length && showEmpty) console.log(C.dim('  No related chats saved in this workspace.'));
    } catch {
      if (showEmpty) console.log(C.dim('  Could not read related chats.'));
    }
  };
  const tracker = new FailureTracker();
  // Provider parks persist across restarts/processes (audit 456):
  // a 429 earned by any instance parks the provider for all of
  // them until expiry, instead of each re-burning the front rung.
  attachProviderParks(tracker);
  // No daily venice-guest park is seeded: a cap switches guest model/browser
  // session and the task continues; the next request starts fresh.
  // Models a provider rejected as unknown (BAD_MODEL) this session,
  // keyed "provider/id" -> blacklist expiry. completeWithFailover adds
  // to this map on each rejection and skips unexpired entries without
  // spending a call, so one stale model id costs one fast failure per
  // cooldown instead of one per turn — and never locks a rung out for
  // the whole session over one rejection.
  const sessionBadModels = new Map();
  const liveBadModels = () => [...sessionBadModels.entries()]
    .filter(([, until]) => until > Date.now()).map(([key]) => key);
  // One-shot runs are ephemeral unless --session names a saved one: a
  // script that runs fifty prompts must not fill the session list.
  let session;
  if (oneShot) {
    if (args.resume || args.continue) session = await resumeSession(store, args.resumeId || args.session || null);
    else session = await resolveOneShotSession(store, args.session || worktreeSessionId, root);
  } else if (args.resume || args.continue) {
    session = await resumeSession(store, args.resumeId || args.session || null);
  } else if (args.session || process.env.TERMUX_CODE_SESSION_ID) {
    session = await resolveOneShotSession(store, args.session || process.env.TERMUX_CODE_SESSION_ID, root);
    delete process.env.TERMUX_CODE_SESSION_ID;
  } else {
    // A fresh start never adopts an old session or queues "continue" just
    // because a checkpoint exists. The quiet-start notice says unfinished
    // work is available; the owner resumes explicitly (continue, /resume,
    // or a same-prompt re-run), and turn() picks the checkpoint up then.
    session = { meta: { id: null, title: 'untitled' }, messages: [] };
  }
  currentSessionId = session.meta.id || currentSessionId;
  currentWorkspace = root;
  // Sessions saved before the gateway-shape fix can carry poisoned entries
  // (an undefined assistant message serialized as null); drop them here so
  // a poisoned session self-heals instead of failing every later message.
  const cleanedSession = cleanMessages(session.messages);
  const messages = cleanedSession.length
    ? cleanedSession
    : [{ role: 'system', content: SYSTEM_PROMPT }];
  const sessionAttachments = [];
  const usageLedger = new UsageLedger({
    file: process.env.TERMUX_CODE_USAGE_FILE || defaultUsageFile(),
    sessionId: session.meta.id || null,
  });
  // The structured todo list travels with the session, so --resume and
  // /session show the same open steps the previous run saw. The file set and
  // the dirty baseline travel too, so /diff and /commit mean the same thing
  // in a resumed session.
  // Per-chat manifest.txt / AGENTS.md, keyed by session id beside the
  // session JSONL. A fresh chat (no id yet) starts with none; resuming
  // this chat restores its own; another chat can never see them.
  const emptyChatFiles = () => ({ manifest: null, agents: null, pending: null, pendingWorkspaceFile: false });
  let chatFiles = session.meta.id
    ? await loadChatFiles(SESSIONS_DIR, session.meta.id).catch(() => emptyChatFiles())
    : emptyChatFiles();
  let todos = restoreTodos(session.meta?.todos);
  let sessionFiles = new Set(Array.isArray(session.meta?.files) ? session.meta.files : []);
  let baselineDirty = new Set(Array.isArray(session.meta?.baseline) ? session.meta.baseline : initialDirty);
  let baseHead = typeof session.meta?.baseHead === 'string' ? session.meta.baseHead : initialHead;
  const noteChanged = (paths = []) => {
    for (const p of paths) {
      const rel = String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
      if (rel && !rel.startsWith('/') && !rel.includes('\0') && rel !== '(project files)' && !rel.split('/').includes('..')) sessionFiles.add(rel);
    }
  };
  // Always use the active workspace's memory, not stale system instructions
  // embedded in an older session from another working directory.
  // Skills ride with the project instructions (not memory, which strips to the
  // end of the prompt), so every refresh of the system prompt keeps them.
  let outputStyle = await loadOutputStyle(root, { home: HOME_DIR });
  const buildProjectNote = async (promptText = args.prompt || '') =>
    (await projectInstructions(root, { home: HOME_DIR })) + await skillsNoteForPrompt(root, promptText, HOME_DIR) + styleNote(outputStyle);
  let projectNote = await buildProjectNote();
  const applyChatFilesToPrompt = () => {
    const i = messages.findIndex((m) => m?.role === 'system');
    if (i >= 0) messages[i] = { ...messages[i], content: withChatFiles(messages[i].content, chatFiles) };
  };
  const refreshProjectContext = () => {
    applyProjectInstructions(messages, SYSTEM_PROMPT, projectNote);
    // The workspace brief loads inside projectNote; this chat's own
    // AGENTS.md layers after it (and wins conflicts for this chat),
    // and this chat's manifest.txt rides as standing context.
    applyChatFilesToPrompt();
  };
  const reloadPluginStuff = async () => {
    const loaded = await loadCommands(root, { reserved: builtinCommandNames, home: HOME_DIR });
    customCommands = loaded.commands;
    rejectedCommands = loaded.rejected;
    hooksReport = await loadHooksReport(root, { home: HOME_DIR });
    projectNote = await buildProjectNote();
    refreshProjectContext();
  };

  /** Persist the conversation without ever breaking the loop. A failed
   *  save is no longer silent: if the phone can't write, Jay should know
   *  his turns may not survive a restart. */
  const persist = async () => {
    // A fresh session has no id until it says something: create it on the
    // first real turn, so a launch that never speaks leaves no empty session
    // behind and /sessions only lists conversations that happened.
    if (!session.meta.id && !oneShot) {
      try {
        session = { ...session, meta: await store.create('untitled', worktreeSessionId || null, root) };
      } catch {
        /* keep chatting; the save below reports the failure */
      }
    }
    if (!session.meta.id) return; // one-shot without --session: nothing to save
    try {
      if (session.meta.title === 'untitled') {
        const title = deriveTitle(messages, 'untitled');
        if (title !== 'untitled') session.meta = await store.rename(session.meta.id, title);
      }
      // A pulled secret lives in task context only: the persisted
      // session carries the redacted form, never the value.
      const persistMessages = redactDeep(activeVault?.unlocked
        ? JSON.parse(activeVault.redact(JSON.stringify(messages)))
        : messages);
      session.meta = await store.save(session.meta.id, redactDeep(persistMessages), {
        todos,
        files: [...sessionFiles].slice(0, 500),
        baseline: [...baselineDirty].slice(0, 500),
        baseHead,
      });
    } catch (err) {
      logFailureDetail(root, 'session-save', err);
      console.log(C.dim(`  [sessions] could not save this turn (${safeFailureLine(err, { action: 'save failed' })}); chatting continues, but a restart may lose it.\n`));
    }
  };

  /* ----- per-chat manifest.txt / AGENTS.md ----- */

  const loadChatFilesForSession = async () => {
    chatFiles = session.meta.id
      ? await loadChatFiles(SESSIONS_DIR, session.meta.id).catch(() => emptyChatFiles())
      : emptyChatFiles();
    return chatFiles;
  };

  const clearPending = async () => {
    chatFiles.pending = null;
    chatFiles.pendingWorkspaceFile = false;
    if (session.meta.id) await clearPendingChatFile(SESSIONS_DIR, session.meta.id).catch(() => {});
  };

  // Only an explicit "in the workspace" ask writes ./manifest.txt or
  // ./AGENTS.md. A symlink at that path is never followed.
  const writeWorkspaceChatFile = async (kind, content) => {
    const target = path.join(root, CHAT_FILES[kind].file);
    let existed = false;
    try {
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        return { ok: false, reason: `${CHAT_FILES[kind].file} in the workspace is not a regular file, so it was not written` };
      }
      existed = true;
    } catch (err) {
      if (err?.code !== 'ENOENT') { logFailureDetail(root, 'chat-file-check', err); return { ok: false, reason: safeFailureLine(err, { action: `could not check ${target}` }) }; }
    }
    let handle;
    try {
      handle = await fs.open(
        target,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW,
        0o600,
      );
      await handle.writeFile(String(content).trim() + '\n', 'utf8');
    } catch (err) {
      logFailureDetail(root, 'chat-file-write', err);
      return { ok: false, reason: safeFailureLine(err, { action: `could not write ${target}` }) };
    } finally {
      if (handle) await handle.close().catch(() => {});
    }
    return { ok: true, existed, target };
  };

  const chatFileShowLines = (kind) => {
    const name = CHAT_FILES[kind].file;
    const text = chatFiles[kind];
    if (!text) {
      return [
        `No ${name} saved for this chat.`,
        kind === 'manifest'
          ? 'Paste one headed "manifest TXT" (or say "set manifest TXT") and it saves for this chat only. A new chat will not carry it.'
          : 'Paste one headed "agent MD" (or say "set agent MD") and it saves for this chat only. The workspace AGENTS.md still loads as the project brief; a per-chat AGENTS.md layers over it for this chat.',
      ];
    }
    return [
      `${name} saved for this chat only (${text.length} chars). A new chat will not carry it.`,
      ...(kind === 'agents'
        ? ['Precedence: the workspace AGENTS.md still loads; this chat AGENTS.md wins where they conflict, for this chat only.']
        : []),
      '',
      ...text.split('\n'),
    ];
  };

  /**
   * Apply a parsed chat-file message (lib/chat-files.mjs). Returns the
   * plain confirmation lines to print and any task text from the same
   * message to run after saving ('' when the message was only the file).
   */
  const applyChatFileParse = async (parsed) => {
    const lines = [];
    if (!parsed) return { lines, rest: '' };

    if (parsed.type === 'cancel-pending') {
      const name = CHAT_FILES[parsed.kind].file;
      await clearPending();
      lines.push(`Cancelled. No ${name} was saved for this chat.`);
      return { lines, rest: '' };
    }

    if (parsed.type === 'show') {
      return { lines: chatFileShowLines(parsed.kind), rest: '' };
    }

    if (parsed.type === 'clear') {
      const name = CHAT_FILES[parsed.kind].file;
      const had = Boolean(chatFiles[parsed.kind]);
      if (session.meta.id) await clearChatFile(SESSIONS_DIR, session.meta.id, parsed.kind).catch(() => {});
      chatFiles[parsed.kind] = null;
      if (chatFiles.pending === parsed.kind) await clearPending();
      applyChatFilesToPrompt();
      lines.push(had
        ? `${name} removed for this chat only. The workspace ${name} was not touched.`
        : `No ${name} was saved for this chat. The workspace ${name} was not touched.`);
      return { lines, rest: '' };
    }

    if (parsed.type === 'pending') {
      const name = CHAT_FILES[parsed.kind].file;
      if (!session.meta.id && !oneShot) await persist();
      chatFiles.pending = parsed.kind;
      chatFiles.pendingWorkspaceFile = Boolean(parsed.workspaceFile);
      const saved = session.meta.id
        ? await savePendingChatFile(SESSIONS_DIR, session.meta.id, parsed.kind, { workspaceFile: parsed.workspaceFile }).catch(() => false)
        : false;
      lines.push(
        `Paste the ${name} content as your next message and it will save for this chat only` +
        (parsed.workspaceFile ? ` and write ./${name} in the workspace.` : '. A new chat will not carry it.') +
        (saved ? '' : ' (This run has no named chat, so use --session <id> or the REPL for the paste to land in the same chat.)')
      );
      return { lines, rest: '' };
    }

    if (parsed.type === 'set') {
      if (!session.meta.id && !oneShot) await persist();
      const sessionId = session.meta.id || null;
      for (const set of parsed.sets) {
        const name = CHAT_FILES[set.kind].file;
        const capped = set.content.slice(0, CHAT_FILE_LIMIT).trim();
        const truncated = set.content.length > CHAT_FILE_LIMIT;
        const truncNote = truncated ? ` Only the first ${CHAT_FILE_LIMIT} chars were kept.` : '';
        const showCmd = set.kind === 'manifest' ? '/manifest' : '/agents show';
        const clearCmd = set.kind === 'manifest' ? '/manifest clear' : '/agents clear';

        if (set.workspaceFile) {
          const written = await writeWorkspaceChatFile(set.kind, capped);
          if (!written.ok) {
            lines.push(`${written.reason}. Saving it for this chat only instead.`);
          } else if (set.kind === 'agents') {
            // The workspace file is now the project brief; drop any
            // per-chat layer so the two cannot fight, and reload it.
            if (sessionId) await clearChatFile(SESSIONS_DIR, sessionId, 'agents').catch(() => {});
            chatFiles.agents = null;
            projectNote = await buildProjectNote('');
            refreshProjectContext();
            lines.push(
              `Wrote ./${name} in the workspace${written.existed ? ' (replaced the old one)' : ''}. ` +
              `It loads as the project brief; no per-chat ${name} is layered over it.${truncNote}`
            );
            continue;
          } else {
            lines.push(
              `Wrote ./${name} in the workspace${written.existed ? ' (replaced the old one)' : ''}.`
            );
            // A workspace manifest.txt is not auto-loaded, so the
            // per-chat copy below is what applies it to this chat.
          }
        }

        if (sessionId) {
          try {
            const savedFile = await saveChatFile(SESSIONS_DIR, sessionId, set.kind, set.content);
            chatFiles[set.kind] = savedFile.text;
            lines.push(
              `${name} saved for this chat only (${savedFile.chars} chars). ` +
              `A new chat will not carry it; ${showCmd} shows it, ${clearCmd} removes it.${truncNote}`
            );
          } catch (err) {
            chatFiles[set.kind] = capped;
            logFailureDetail(root, 'chat-file-save', err);
            lines.push(`${name} applies to this chat, but saving it failed (${safeFailureLine(err, { action: 'save failed' })}), so resuming may lose it.${truncNote}`);
          }
        } else {
          chatFiles[set.kind] = capped;
          lines.push(
            `${name} applies to this run only (${capped.length} chars): this one-shot has no named chat to save it to. ` +
            `Use --session <id> and it will save for that chat.${truncNote}`
          );
        }
      }
      await clearPending();
      applyChatFilesToPrompt();
      return { lines, rest: parsed.rest || '' };
    }

    return { lines, rest: '' };
  };

  /** Preserve the full transcript before compaction rewrites live history. */
  const archiveContext = async () => {
    if (!session.meta.id) return null;
    return store.archive(session.meta.id, messages, { label: 'precompact', meta: session.meta });
  };
  const onContextCompacted = async () => {
    await persist();
    try {
      memory = await loadMemoryHierarchy(root, { home: HOME_DIR });
      memoryV2 = await loadMemoryV2(root, { home: HOME_DIR });
      projectNote = await buildProjectNote();
      refreshProjectContext();
      await runHookEventWithLog('InstructionsLoaded', { payload: eventPayload({ event: 'InstructionsLoaded', sessionId: session.meta.id ?? null, cwd: root, reason: 'post_compaction' }) });
    } catch (err) {
      logFailureDetail(root, 'post-compact-context', err);
    }
  };

  const setTodos = (next) => {
    todos = restoreTodos(next);
    if (session?.meta) session.meta.todos = todos;
  };
  /** Pre-image snapshot for one mutating call. Never breaks the turn. */
  const rewindStore = {
    enabled: rewindSettings.enabled,
    async snapshot(call, conversation, turn, turnLabel) {
      if (!rewindSettings.enabled) return { ok: false, reason: 'disabled' };
      const result = await createCheckpoint({
        root,
        sessionId: session.meta?.id || 'no-session',
        tool: call.name,
        args: call.args,
        conversation,
        turn,
        turnLabel,
        todos,
        module: call.args?.path || call.args?.command || call.name,
        stepId: `turn-${turn}-${call.name}`,
        runId: activeRunId || null,
        externalEffects: detectExternalEffects(call.name, call.args, { root }).map((e) => e.text),
        ...rewindSettings,
      }).catch((err) => {
        logFailureDetail(root, 'rewind-checkpoint', err);
        return { ok: false, reason: safeFailureLine(err, { action: 'checkpoint failed' }) };
      });
      if (state.verbose && result.ok && result.note) console.log(C.amber('  [checkpoint] ' + result.note));
      if (!result.ok && result.reason && result.reason !== 'disabled' && result.reason !== 'no affected files') {
        if (state.verbose) console.log(C.dim(`  [checkpoint] not saved: ${result.reason}`));
      }
      return result;
    },
  };

  // The session's own commands, callable from a tool. A phone keyboard is the
  // worst input device this CLI has, so the model runs /context, /compact,
  // /export, /sessions and /failover itself when the conversation calls for
  // one; these read and mutate exactly the state the REPL does.
  const sessionCommands = {
    context: () => {
      const budget = contextBudgetFor(model);
      const usage = contextUsage({ messages, model, budget });
      return {
        messages: messages.length,
        chars: contextChars(messages),
        tokens: usage.tokens,
        contextWindow: usage.window,
        percent: usage.percent,
        compactAt: usage.compactAt,
        warn: usage.warn,
      };
    },
    compact: async (args = {}) => {
      await archiveContext();
      const budget = contextBudgetFor(model);
      const res = await compactInPlace(messages, {
        summarize, force: true, ...budget, keepChars: budget.keepChars,
        keepTurns: budget.keepTurns, instructions: String(args.instructions || ''), todos,
        pinnedPrompt: activeBigPrompt,
      }).catch(() => null);
      if (!res) return { compacted: false, note: 'nothing old enough to compact yet' };
      await persist();
      await onContextCompacted?.(res);
      return { compacted: true, dropped: res.dropped, beforeChars: res.before, afterChars: res.after };
    },
    // Saving first is load-bearing: a fresh session has no id until persist()
    // creates one, so a first-turn export used to fail without writing a file.
    export: async (args = {}) => exportSession({
      args,
      session,
      sessionsDir: SESSIONS_DIR,
      root,
      store,
      ensureSaved: async () => { await persist(); return session; },
    }),
    sessions: async () => {
      const all = await store.list();
      return { current: session.meta.id || null, count: all.length, sessions: all.slice(0, 20) };
    },
    failover: () => ({ failures: tracker.summary(), blacklistedModels: liveBadModels() }),
  };

  /**
   * Session-level switches that the REPL can change at runtime. Quiet is
   * the default: a failed provider is a detail, not news.
   */
  // Plan mode (/plan): read-only until the user approves with /plan go.
  const planState = { on: false }; // plan mode is gone; never read-only
  // Interactive effort is always adaptive. Explicit legacy launch flags
  // still work for one-shot scripts; a saved interactive setting cannot pin it.
  const state = {
    verbose: Boolean(args.verbose),
    turnEffort: 'fast',
    turnRoute: null,
    planningObjective: null,
    planningPanel: null,
    reconnectLocalTask: false,
  };
  // Floundering escalation (Dec 14, smarter round two): when the
  // loop sees repeated failure it asks for the strongest rungs on
  // the next provider call. A manual --model / /model choice still
  // wins at the call site; this only reorders the routed chain.
  const escalateRoute = () => {
    const next = escalatedRoute(state.turnRoute);
    if (!next) return false;
    state.turnRoute = next;
    // Escalation is internal plumbing: off the default screen, where
    // J asked to see what it is doing, not model routing. Verbose only.
    if (state.verbose) console.log(C.dim('  [route] Repeated failure; escalating to the strongest routes for the next attempt.'));
    return true;
  };
  let chatContinuity = [];
  const prepareReasoning = async (text, transcript = messages, { quiet = false } = {}) => {
    if (!quiet) narration.start('Planning', 'checking the task and context', { immediate: true });
    try {
    chatContinuity = [];
    const hasConversation = transcript.some(message => message.role === 'assistant');
    if (shouldUseChatContinuity(text, { hasConversation })) {
      const earlierChats = await store.recentWorkspaceSessions({ excludeId: session.meta.id }).catch(() => []);
      chatContinuity = selectChatContinuity(earlierChats, text);
    }
    const { objective, continued } = resolvePlanningObjective(text, state.planningObjective);
    const policy = reasoningPolicy(objective, 'adaptive', MAX_STEPS);
    state.turnEffort = policy.effort;
    // Task-based routing for this turn, from the same objective text the
    // effort policy reads. A manual model choice overrides it later, at
    // the call site; a compaction/summarize call never sees it (it runs
    // on its own message list, not the conversation).
    state.turnRoute = classifyTaskRoute(objective);
    state.reconnectLocalTask = supportsLocalPlanning(objective);
    if (transcript[0]?.role === 'system') {
      // Saved decisions are project-local and re-read each turn, including
      // after /new. Never add raw messages from another conversation.
      transcript[0] = { ...transcript[0], content: withMemory(transcript[0].content, await memoryNote(root)) };
      const cachedPanel = continued && policy.effort === 'deep' ? state.planningPanel : null;
      if (!quiet && !cachedPanel && policy.effort === 'deep') narration.setDetail('planning panel checking the approach');
      // Big prompts and staged 100k tasks use the instant local checklist:
      // extra reviewer models before the first action add dead wait without
      // changing the plan. Small prompts keep the full adaptive panel.
      const panelModels = (activeBigPrompt || objective.length >= 1200)
        ? []
        : freeInferenceModels(models, freeOnly);
      const panel = cachedPanel || await adaptivePanel({
        prompt: objective, effort: policy.effort, models: panelModels, primary: model, tracker,
        advise: (m, query, signal) => {
          if (!freeInferenceModels([m], freeOnly).length) throw new Error('Reviewer excluded by free-only cost policy.');
          return complete(m, query, process.env, [], { effort: 'fast', baseTools: false, signal });
        },
      });
      transcript[0] = { ...transcript[0], content: withPanelNote(transcript[0].content, panel) };
      state.planningObjective = policy.effort === 'deep' && planningCategory(objective) ? objective : null;
      state.planningPanel = state.planningObjective ? panel : null;
      if (state.verbose) {
        if (cachedPanel) console.log(C.dim('  [planning panel] reusing current engineering checklist'));
        else if (panel.reviewers) console.log(C.dim(`  [planning panel] ${panel.reviewers} independent reviewer(s) · ${panel.checks.length} checks`));
        else if (panel.source === 'local') console.log(C.dim(`  [planning panel] no reviewer available · ${panel.checks.length} local checklist items`));
      }
      // Security work gets a real health result before the model speaks, so a
      // "here's how to access it legally" menu can no longer stand in for it.
      if (!quiet) narration.setDetail('checking whether recon applies');
      transcript[0] = {
        ...transcript[0],
        content: await withReconPreflight(
          withReasoningNote(transcript[0].content, policy.effort, { prompt: text }),
          text,
          {
            // A resolver, not a snapshot: when the scanner is started during
            // this turn its URL (and fresh access code) is picked up by the
            // very next check instead of the settings captured here.
            recon: currentRecon,
            reconActive: reconActiveNow(),
            reconState: reconSession,
            startBackend: ensureLocalRecon,
            // A route that can drive native tools gets the full pentest
            // playbook; text-protocol models get the short hint and the
            // pre-flight the CLI runs for them.
            toolCapable: capabilities(model).tools,
            // Earlier user turns let "scan it" refer back to a target they
            // already said they own.
            transcript: transcript.filter((m) => m.role === 'user').slice(-4).map((m) => String(m.content || '')),
          },
          // Shown regardless of what the model does with the note; a cached
          // repeat is not news.
          (result, meta = {}) => {
            if (meta.cached) return;
            console.log(C.dim(`  [recon] ${sanitizeNarrationText(result, { max: 160 })}`));
          }
        ),
      };
    }
    return policy;
    } finally {
      if (!quiet) narration.stop();
    }
  };
  refreshProjectContext();

  /**
   * The abort signal for the turn currently running, if any. Autopilot
   * sets it from its per-cycle AbortController so an in-flight model call
   * stops when the run's wall-clock budget is spent; every other turn
   * leaves it null and the completion paths behave exactly as before.
   */
  let activeTurnSignal = null;
  let activeTurnAbort = null;
  // Audit 476: ONE Venice guest call per user TURN, shared by
  // every step and subagent of that turn. The mark used to be
  // created per completeFor() call (per step), and a successful
  // guest reply parks nothing, so a multi-step turn burned the
  // ~8/day cap step after step. Reset only at a new user turn
  // (one-shot entry, REPL input); autopilot is one user ask, so
  // its cycles share the scope. Internal calls filter guest out
  // before dispatch and never spend it.
  let turnGuestAttempted = { attempted: false };
  const beginGuestTurn = () => { turnGuestAttempted = { attempted: false }; };
  // Wall-clock deadline of the active one-shot build; every provider wait and
  // step ceiling is clamped to the remaining budget so no call or next route
  // can outlive it.
  let activeBuildDeadlineMs = null;
  // Per-task tool list: core file/shell/test tools always; optional groups
  // only when the request needs them.
  let activeTaskToolScope = null;

  /* ---------- message queue while a task runs ---------- */

  function queuePromptLabel() {
    const count = messageQueue.size ? `queue(${messageQueue.size}) ` : 'queue ';
    return `${C.dim(count)}${C.amber('❯')} `;
  }

  function updateQueuePrompt() {
    if (terminalEditor) rl.setQueuePrompt?.(queuePromptLabel());
  }

  function printQueueLines(lines) {
    for (const line of lines) console.log(C.dim(`  [queue] ${line}`));
  }

  /**
   * One message typed while a task runs. /queue controls act at once;
   * everything else queues exactly as typed and is only interpreted when
   * it sends as the next prompt, in order.
   */
  function handleQueuedText(text) {
    if (String(text ?? '').trim() === '/status') {
      const lines = activeWorkStatus
        ? activeWorkStatus.lines()
        : ['no task running', `queued follow-ups ${messageQueue.size}`];
      for (const line of lines) console.log(C.dim(`  [status] ${line}`));
      updateQueuePrompt();
      return;
    }
    const command = parseQueueCommand(text);
    if (command) {
      printQueueLines(applyQueueCommand(messageQueue, command, { running: true }));
      persistQueue();
      updateQueuePrompt();
      return;
    }
    if (!String(text ?? '').trim()) return;
    if (messageQueue.push(text) === null) {
      console.log(C.amber(`  [queue] queue is full (${QUEUE_LIMIT}); message not queued. /queue clear drops the queued ones.`));
      return;
    }
    persistQueue();
    console.log(C.dim(`  [queue] ${queuedLine(messageQueue, text, { running: true })}`));
    updateQueuePrompt();
  }

  function startQueueCapture(goal = '') {
    if (oneShot || queueCaptureActive) return false;
    // Tracker exists from the moment the task starts (prep included),
    // so /status typed early still prints the live snapshot.
    if (!activeWorkStatus) {
      activeWorkStatus = createWorkStatus({
        goal, stallMs: timeouts.stallMs ?? 105_000,
        queuedCount: () => messageQueue.size,
      });
      activeWorkStatus.beginStep({ step: 1 });
      activeWorkStatus.waiting('preparing the task');
    }
    queueCaptureActive = true;
    queueInterruptRequested = false;
    if (terminalEditor) {
      rl.startQueueCapture({
        onSubmit: handleQueuedText,
        onInterrupt: () => interruptActiveTurn(),
        prompt: queuePromptLabel(),
      });
    }
    if (!queueHintShown) {
      queueHintShown = true;
      console.log(C.dim('  [queue] type a message to queue it · ctrl-c to stop'));
    }
    return true;
  }

  function stopQueueCapture() {
    activeWorkStatus = null;
    narration.setStatusProvider?.(null);
    if (!queueCaptureActive) return;
    queueCaptureActive = false;
    queueInterruptRequested = false;
    if (terminalEditor) rl.stopQueueCapture();
  }

  /**
   * Ctrl-C stops the running turn, not the session: the abort controller is
   * wired into every model call, and the REPL prompt comes back. Queued
   * messages are kept but held — they do not auto-send after an interrupt;
   * /queue send releases them, /queue clear drops them. Returns false when
   * nothing is running, so the caller can close the CLI as before.
   */
  function interruptActiveTurn() {
    if (!activeTurnAbort && !queueCaptureActive) return false;
    sessionSwarmTiming.noteInterruption();
    queueInterruptRequested = true;
    if (activeTurnAbort) {
      try { activeTurnAbort.abort(); } catch { /* already aborted */ }
    }
    if (oneShotActive) {
      // A print run has no session prompt to return to. The abort signal
      // kills the running child process group; exit 130 is the stable
      // contract a shell script can test.
      if (!process.exitCode) process.exitCode = 130;
      console.error(C.amber('  [interrupt] stopped; exit 130.'));
      return true;
    }
    messageQueue.held = true;
    console.log(C.amber('\n  [interrupt] stopping this turn; session kept.'));
    if (messageQueue.size) {
      printQueueLines(formatQueueLines(messageQueue, { running: true }));
    } else {
      console.log(C.dim('  [queue] anything you queue now is held until /queue send.'));
    }
    updateQueuePrompt();
    return true;
  }

  // External timeout (SIGTERM): full total report from recorded
  // facts, then exit 143 — never a silent kill mid-task.
  installTerminationReportHandler();
  process.on('SIGINT', () => {
    if (interruptActiveTurn()) return;
    if (messageQueue.size) {
      persistQueue(); console.log(C.amber(`  [queue] ${messageQueue.size} queued message(s) kept for next launch.`));
    }
    if (rl?.close) rl.close();
  });

  /**
   * One assistant step over an arbitrary message list, through the
   * gateway when one is configured, else direct. Both modes walk the
   * failover chain: the chosen model first, then the rest of the
   * catalogue when it fails or returns nothing. A down gateway falls back
   * to direct providers and can be tried again after its cooldown.
   */
  const accessBlocks = new Map();
  // Session route health: first-attempt success per route+task
  // kind plus queue/latency signals, recorded by every failover
  // walk and used to reorder the next one within its structural
  // bands. Session-scoped like the tracker, scores decay to
  // neutral with a 30-minute half-life, cold start changes
  // nothing. A manual pin is never reordered and venice-guest
  // is never promoted by it (lib/failover.mjs).
  // Persisted across launches (decays to neutral in 30 min): after
  // an Android kill the resumed task does not re-pay dead queues.
  const sessionRouteHealth = loadRouteHealth();
  routeHealthForCatalogue = sessionRouteHealth;
  // Audit 466: exact-tool verdicts write through atomically and
  // refresh before selection, so restart/parallel processes keep
  // the demotion (and a later exact pass restores the rung).
  attachExactToolStore(sessionRouteHealth);
  persistRouteHealth(sessionRouteHealth);
  // Queue race session state (2026-12-19): sticky fast routes,
  // identical-prompt cache, queue/generation timing. Session-lived
  // like route health; race itself is bounded in lib/queue-race.mjs.
  const sessionStickyRoutes = new StickyRoutes();
  const sessionPromptCache = new PromptResultCache();
  const sessionTiming = new TimingLedger();
  // Live provider swarm state shared by planner, main agent, subagents,
  // internal calls and error repair: usable-now status, recent success
  // rate, first-token/full-answer timings, processing flag, learned hedge
  // window, and provider wait counted apart from app time.
  const sessionSwarmHealth = new SwarmHealth();
  const sessionSwarmTiming = new ProviderTiming();
  sessionSwarmTiming.start();
  activeSwarmTiming = sessionSwarmTiming;
  // Routes the gateway registry does not know, learned from its
  // BAD_MODEL answers; gateway walks skip them, direct walks ignore
  // the set. Session-scoped, like accessBlocks.
  const gatewayBadModels = new Set();
  const completeForUnderLimit = async (msgs, preferredModel, signal, outputStarted, onFailure, toolScope, narrationOpts = null) => {
    const sameModel = (a, b) => Boolean(a && b && a.id === b.id && a.provider === b.provider);
    // Internal calls (compaction summarize) never touch venice-guest:
    // its ~8/day cap is for the user's own turns, not bookkeeping.
    // The chain drops it and a venice seat re-seats on the next route.
    const internal = narrationOpts?.internal === true;
    const pool = internal ? models.filter((m) => !isGuestModel(m)) : models;
    let primary = preferredModel || model;
    if (internal && isGuestModel(primary)) {
      if (!pool.length) throw new Error('internal call skipped: only venice-guest is available and its daily cap is not spent on bookkeeping');
      primary = pool[0];
    }
    const chain = primary === model || pool.some((m) => sameModel(m, primary)) ? pool : [primary, ...pool];
    const effort = state.turnEffort;
    const onProviderEvent = typeof narrationOpts?.onProviderEvent === 'function'
      ? narrationOpts.onProviderEvent : null;
    const emitProviderEvent = (event) => {
      try { onProviderEvent?.(event); } catch { /* narration never breaks a provider call */ }
    };
    const printRetry = (info) => { if (state.verbose) console.log(C.dim(`  [net] ${retryLine(info)}`)); };
    const retryFor = (candidate) => (info) => {
      if (onProviderEvent) {
        emitProviderEvent({ type: 'retry', ...info, provider: candidate?.provider, modelId: candidate?.id });
      } else {
        printRetry(info);
      }
    };
    // Per-call wait budget: a slow queue rotates to another route after this
    // window, while --timeout / --build-budget keep bounding the whole task.
    // One-file staged builds cut the per-call wait: a busy queue must not eat
    // a whole file step; the chain rotates to the next healthy route after 60s.
    const baseCallWaitMs = Math.min(timeouts.firstTokenMs, timeouts.callWaitMs ?? timeouts.firstTokenMs);
    const perCallWaitMs = activeBigPrompt?.reference ? Math.min(baseCallWaitMs, 30_000) : baseCallWaitMs;
    // Use this per-call bound inside the policy too: callHorde reads
    // opts.timeouts.callWaitMs for its queue budget, not routeTimeoutMs.
    const callTimeouts = { ...timeouts, callWaitMs: perCallWaitMs };
    const chainOpts = {
      verbose: state.verbose, ...effortConfig(effort), signal,
      // Failover emits a retry event for narration; printing here too
      // would say the same retry twice.
      onRetry: onProviderEvent ? () => {} : printRetry,
      onEvent: onProviderEvent || undefined,
      onFailure, accessBlocks, gatewayBadModels, reportWinnerInTurn: Boolean(onProviderEvent), routeTimeoutMs: perCallWaitMs, timeouts: callTimeouts, onStallCheckpoint: narrationOpts?.onStallCheckpoint, seedHordeJobs: narrationOpts?.seedHordeJobs, promptHash: narrationOpts?.promptHash, onHordeJob: narrationOpts?.onHordeJob,
      onSwarmAttempt: (a) => sessionSwarmTiming.noteRouteCall({
        ok: a.ok,
        cancelled: /^cancelled|sibling won|aborted/i.test(String(a.error ?? '')),
      }),
    };
    // Task-based routing: only for the conversation's own turns (msgs ===
    // messages — a compaction/summarize call runs on its own list), only
    // while the seat is the default model, and only while the knob is on.
    // A preferredModel for this call or a manual --model / /model choice
    // wins over routing, and 'balanced' leaves the chain order alone.
    const route = msgs === messages && !preferredModel && !modelManuallyChosen && routingEnabled(cfg) ? state.turnRoute : null;
    // Wire the manual pin through: this was never passed, so
    // runFailoverTurn treated a --model / /model choice as a mere
    // seat preference and stickiness/parks silently substituted
    // another provider (live 2026-12-17: "Venice guest" answered
    // from weak Horde). Conversation turns only — an internal
    // summarize call must not burn a capped pin's daily budget.
    chainOpts.manualModel = msgs === messages && !preferredModel && modelManuallyChosen;
    // A pinned route that goes silent must fail over to the next working
    // uncensored route by itself (never stop and ask for "continue").
    // Venice-guest stays one exact capped call: no automatic substitute.
    chainOpts.pinSilentFallback = Boolean(chainOpts.manualModel && !isGuestModel(primary));
    // Audit 475/476: one guest call per turn across gateway +
    // direct walks, re-walks, steps and subagents (shared
    // turn-scoped mark, reset only on a new user turn).
    chainOpts.guestAttempted = narrationOpts?.guestAttempted;
    chainOpts.routeHealth = sessionRouteHealth;
    chainOpts.swarmHealth = sessionSwarmHealth;
    // Queue-aware phase routing: race the best few healthy uncensored
    // routes (named Horde workers including GLM-Steam-320B when usable,
    // plus the proven uncensored routes) for each model call at the same
    // time; first usable answer wins, the rest stop. Pinned non-guest
    // routes join the race with fallbacks (pinSilentFallback); venice-guest
    // stays exact and picker-only. TERMUX_CODE_QUEUE_RACE=0 turns it off.
    chainOpts.bigPromptFastFallback = Boolean(activeBigPrompt?.reference);
    // A staged file step must not walk the whole pool: three routes on a 30s
    // per-call wait is the budget; later steps rotate to the survivors.
    if (activeBigPrompt?.reference) chainOpts.maxAttempts = 3;
    chainOpts.queueRace = cfg.gateway || process.env.TERMUX_CODE_QUEUE_RACE === '0'
      || (chainOpts.manualModel && isGuestModel(primary)) ? undefined : {
      maxConcurrent: 3,
      // Start all selected routes together; no hedge wait on a slow lead.
      hedgeDelayMs: 0,
      // Drop any route whose live eta exceeds the per-call wait cap.
      busyEtaSeconds: activeBigPrompt?.reference ? Math.max(5, Math.round(perCallWaitMs / 1000)) : undefined,
      hedgeHealth: sessionSwarmHealth,
      swarmHealth: sessionSwarmHealth,
      sticky: sessionStickyRoutes,
      timing: sessionTiming,
      cache: sessionPromptCache,
      cacheKey: promptCacheKey({ messages: msgs, taskKind: chainOpts.taskKind || 'general', workspaceStamp: root || '' }),
      hordeCancel: { apiKey: process.env.AIHORDE_API_KEY || '0000000000' },
    };
    chainOpts.warmupMs = Number.isFinite(Number(narrationOpts?.warmupMs)) && Number(narrationOpts.warmupMs) > 0
      ? Number(narrationOpts.warmupMs) : undefined;
    chainOpts.currentPhase = narrationOpts?.currentPhase || activeBigPrompt?.currentPhase || '';
    chainOpts.nextDeliverable = narrationOpts?.nextDeliverable || '';
    chainOpts.scope = narrationOpts?.scope || (msgs === messages ? 'task' : 'task:internal');
    chainOpts.taskKind = internal ? 'internal'
      : msgs === messages ? (state.turnRoute?.routeClass || 'balanced')
      : 'general';
    if (route?.routeClass === 'heavy' || route?.routeClass === 'fast') {
      chainOpts.routeClass = route.routeClass;
      chainOpts.routeReason = route.reason;
      // Once per turn, not once per step: the same line every step is noise.
      chainOpts.routeLineShown = state.routeLineFor === route;
      state.routeLineFor = route;
    }
    const excerpts = msgs === messages ? chatContinuity : [];
    const compactContext = activeBigPrompt;
    // One shared prepared prompt per message list: every racer/swarm member
    // gets the identical array instead of rebuilding or multiplying it.
    const preparedMessageCache = new WeakMap();
    const prepareMessages = (source) => {
      if (source && typeof source === 'object' && preparedMessageCache.has(source)) return preparedMessageCache.get(source);
      const bigMode = msgs === messages && !internal && Boolean(compactContext?.reference);
      const compacted = bigMode ? compactBigPromptMessages(source, compactContext) : source;
      const out = compacted.map((msg, i) => {
        if (i !== 0 || msg?.role !== 'system') return msg;
        let content = msg.content;
        if (bigMode) content = compactBigPromptSystem(content, compactContext);
        content = (isUntrackable()
          ? scrubAppIdentifiers(withChatContinuity(content, excerpts), { home: HOME_DIR, root })
          : withChatContinuity(content, excerpts)) + '\n\n' + effortInstruction(effort);
        return { ...msg, content };
      });
      if (bigMode && !compactContext.firstCallLogged) {
        compactContext.firstCallLogged = true;
        const systemChars = String(out[0]?.content || '').length;
        const messageChars = out.slice(1).reduce((n, m) => n + String(m?.content || '').length, 0);
        compactContext.firstCallPromptChars = systemChars + messageChars;
        compactContext.firstCallLoggedAt = Date.now();
        console.error(C.dim(`  [input] first call prompt text=${systemChars + messageChars} chars (system=${systemChars}, messages=${messageChars}); full ${compactContext.chars || 0}-char request stays on disk`));
      }
      if (source && typeof source === 'object') preparedMessageCache.set(source, out);
      return out;
    };
    const gatewayCompletion = (candidate, context, policy = timeouts) => {
      const pending = completeViaGateway(cfg.gateway, candidate, prepareMessages(context), cfg.gatewayToken, {
        policy, signal, onRetry: retryFor(candidate),
        // An explicit --allowed-tools / named-subagent list must hold
        // on the gateway route too; absent means the full tool set.
        allowedTools: Array.isArray(toolScope?.toolNames)
          ? toolScope.toolNames
          : typeof toolScope === 'function'
            ? TOOL_SCHEMA.map((t) => t.name).filter(toolScope)
            : null,
      });
      if (msgs === messages && !internal && compactContext) compactContext.ingested = true;
      return pending;
    };
    const gatewayTurn = () => runFailoverTurn(
      primary, chain, msgs, tracker, (candidate, context) => gatewayCompletion(candidate, context), sessionBadModels,
      { ...chainOpts, viaGateway: true, seedHordeJobs: undefined, stopOnFailure: err => err?.gatewayTransport === true },
    );
    // Direct calls get MCP schemas in the provider's wire format.
    const directTurn = () => {
      const eligible = freeInferenceModels(chain, freeOnly);
      const selected = freeInferenceModels([primary], freeOnly)[0] || defaultModel(eligible);
      if (!selected) throw new Error('No eligible free inference model is available.');
      // A strict pin excluded by free-only eligibility fails plainly
      // instead of silently seating the default model instead.
      if (chainOpts.manualModel && (selected.id !== primary.id || selected.provider !== primary.provider)) {
        throw new Error(`Pinned model ${primary.provider}/${primary.id} is not eligible under free-only mode; no other provider was substituted. Drop --free-only or pin a free route with /model.`);
      }
      return runFailoverTurn(
        selected,
        eligible,
        msgs,
        tracker,
        (m, context, extra) => {
          const bigForCall = msgs === messages && !internal ? compactContext : null;
          const prepared = prepareMessages(context);
          const callToolScope = bigForCall ? bigTaskToolScope(toolScope, bigForCall.currentPhase) : toolScope;
                      const pending = complete(m, prepared, process.env, m.auth === 'anthropic' ? loadedMcpTools(mcpToolsAnthropic) : loadedMcpTools(mcpToolsOAI), { allowedTool: callToolScope, effort, reasoningEffort: cfg.reasoningEffort || process.env.TERMUX_CODE_REASONING_EFFORT, timeouts: chainOpts.timeouts, onRetry: info => {
            rememberQuotaBackoff(tracker, m.provider, info);
            retryFor(m)(info);
          }, pinned: chainOpts.manualModel === true && isGuestModel(m),
            // Audit 476: manual/strict Horde pin dispatch is exact
            // inside complete() — restriction=[pin], no worker
            // switch, failure surfaces. Only the pin candidate
            // itself gets the flag, never a fallback rung.
            pinStrict: chainOpts.manualModel === true && m.provider === primary.provider
              && String(m.id).trim() === String(primary.id).trim(), onProviderStatus: extra?.onProviderStatus, onHordeJob: narrationOpts?.onHordeJob, bigPrompt: bigForCall, onDelta: chunk => { if (chunk) extra?.onProgress?.('token'); if (activeStreamDelta && !signal.aborted) { outputStarted(); activeStreamDelta?.(chunk); } }, onToolDelta: delta => { extra?.onProgress?.('tool'); if (activeToolDelta && !signal.aborted) { outputStarted(); activeToolDelta?.(delta); } }, resumeHordeJobId: extra?.resumeHordeJobId, onJobId: extra?.onJobId, signal: extra?.signal ?? signal });
          if (bigForCall) bigForCall.ingested = true;
          return pending;
        },
        sessionBadModels,
        chainOpts
      );
    };
    if (freeOnly || !cfg.gateway || Date.now() < gatewayRetryAt) return directTurn();
    try {
      return await gatewayTurn();
    } catch (err) {
      if (signal?.aborted) throw abortError('the gateway');
      let reason = gatewayFallbackReason(err);
      if (!reason) throw err;
      if (reason === 'transport' && msgs === messages && state.reconnectLocalTask && reconActiveOverride !== true &&
          primary.auth !== 'horde' && primary.provider !== 'horde') {
        if (onProviderEvent) emitProviderEvent({ type: 'gateway-reconnect', provider: primary.provider, modelId: primary.id });
        else if (state.verbose) console.log(C.dim('  [gateway] connection lost · retrying the pending request after a short wait'));
        await sleepAbortable(Math.min(5_000, timeouts.retryBaseMs * 2), signal, 'gateway reconnect');
        try {
          const reply = await gatewayCompletion(primary, msgs, { ...timeouts, connectMs: Math.min(timeouts.connectMs, 10_000) });
          if (!isUnusableReply(reply)) {
            tracker.recordSuccess(primary.provider);
            return { ...reply, responseRoute: { id: primary.id, provider: primary.provider, source: primary.source ?? null } };
          }
        } catch (probeError) {
          if (signal?.aborted || probeError?.name === 'AbortError') throw probeError;
          if (probeError?.terminal) reason = 'terminal';
        }
      }
      gatewayRetryAt = Date.now() + gatewayRetryDelayMs(reason);
      if (reason === 'provider-ip-block') return directTurn();
      const message = reason === 'terminal'
        ? 'token rejected. Use /gateway-token to update it'
        : reason === 'upstream-access' ? 'upstream providers denied access. Gateway paused for 5 minutes; check provider access on the gateway'
        : reason === 'transport' ? 'connection unavailable' : 'provider routes unavailable';
      const summary = providerFailureSummary(err.attempts);
      if (onProviderEvent) emitProviderEvent({ type: 'gateway-fallback', message, summary });
      else if (state.verbose) {
        console.log(C.dim(`  [gateway] ${message} · falling back to keyless direct models\n`));
        if (summary) console.log(C.dim(`  [gateway] Failure categories: ${oneLine(summary, 140)}`));
      }
      return directTurn();
    }
  };

  const inToolScope = (names) => {
    const fn = (name) => toolAllowed({ tools: names }, name);
    fn.toolNames = Array.isArray(names) ? names : null;
    return fn;
  };
  const mainToolScope = allowedToolsRun ? inToolScope(allowedToolsRun) : undefined;
  const completeFor = async (msgs, preferredModel = null, toolScope = mainToolScope, narrationOpts = null) => {
    const effectiveToolScope = toolScope ?? activeTaskToolScope ?? undefined;
    // A staged file step gets one bounded provider wait, not the whole task
    // provider window: a busy queue must fail fast and let the next step retry.
    const stepProviderWaitMs = activeBigPrompt?.reference ? Math.min(timeouts.providerWaitMs, 90_000) : timeouts.providerWaitMs;
    const waitForCall = () => waitForBuildBudget({
      providerWaitMs: Math.min(stepProviderWaitMs, timeouts.callWaitMs ?? stepProviderWaitMs),
      stepCeilingMs: Math.min(timeouts.stepCeilingMs, stepProviderWaitMs),
      deadlineMs: activeBuildDeadlineMs,
    });
    const completedFailures = [];
    const guestAttempted = narrationOpts?.guestAttempted || turnGuestAttempted;
    // A long turn or autopilot run outlives the startup catalogue:
    // refresh a stale snapshot before this step walks it. Fresh
    // snapshots cost one timestamp check and no fetch.
    if (isCatalogueStale(catalogueLoadedAt, Date.now(), catalogueTtlMs())) {
      if (typeof narrationOpts?.onProviderEvent === 'function') {
        try { narrationOpts.onProviderEvent({ type: 'catalogue-refresh' }); } catch { /* narration only */ }
      }
      await refreshCatalogueIfStale();
    }
    sessionSwarmTiming.beginProviderWait();
    // Seed once per step: chain re-walks must not re-poll a seed
    // job the first walk already consumed/faulted/preserved.
    let seedSpent = false;
    try {
      return await withProviderWaitLimit(
        (signal, outputStarted) => retryChainWalk(
          () => {
            const optsForWalk = { ...(narrationOpts || {}), guestAttempted,
              ...(seedSpent && narrationOpts ? { seedHordeJobs: [] } : {}) };
            seedSpent = true;
            return completeForUnderLimit(
              msgs, preferredModel, signal, outputStarted, failure => completedFailures.push(failure), effectiveToolScope, optsForWalk,
            );
          },
          {
            signal,
            ...localReviewRetryOptions({
              tools: allowedToolsRun, mode: permissionMode, explicitSeconds: args.providerWait,
              budgetMs: stepProviderWaitMs,
              recon: Boolean(cfg.gateway) || msgs !== messages || createTaskProgress([...msgs].reverse().find(m => m.role === 'user')?.content).recon,
            }),
            onRetry: ({ error, delayMs, retry, maxRetries }) => {
              const summary = providerFailureSummary(error.attempts);
              if (typeof narrationOpts?.onProviderEvent === 'function') {
                try { narrationOpts.onProviderEvent({ type: 'chain-retry', summary, delayMs, retry, maxRetries }); } catch { /* narration only */ }
              } else if (state.verbose) {
                console.log(C.dim(`  [provider] every route failed (${summary}); walking the chain again in ${Math.round(delayMs / 1000)}s (re-walk ${retry}/${maxRetries})`));
              }
            },
            // Workers come back and queues drain while a walk waits:
            // the re-walk reads a refreshed catalogue when the
            // snapshot has gone stale, not the identical stale chain.
            beforeRetry: async () => { await refreshCatalogueIfStale(); },
          },
        ),
        {
          ms: waitForCall().ms,
          ceilingMs: waitForCall().ceilingMs,
          parentSignal: activeTurnSignal ?? activeTurnAbort?.signal,
        },
      );
    } catch (err) {
      // The outer wait timer can fire before an in-flight attempt hands back a
      // FailoverError. Report only earlier, completed attempts and only their
      // sanitized labels. Never classify the aborted request as a failure.
      if (err instanceof ProviderWaitLimitError && completedFailures.length) {
        err.providerFailures = safeProviderFailureLines(completedFailures);
        err.providerAttemptDetails = safeProviderAttemptLines(completedFailures);
        err.emptyRepliesOnly = /^empty reply: \d+$/.test(providerFailureSummary(completedFailures));
      } else if (err instanceof FailoverError && completedFailures.length) {
        // Keep the completed gateway and retry attempts for /verbose last.
        // The final walk still determines the outcome and retry policy.
        err.providerAttemptDetails = safeProviderAttemptLines(completedFailures);
      }
      throw err;
    } finally {
      // Provider wait is counted apart from app time for every step.
      sessionSwarmTiming.endProviderWait();
    }
  };

  /** Model-written summary for context compaction (lib/context.mjs). */
  const summarize = async (prompt) => {
    const reply = await completeFor([
      { role: 'system', content: SUMMARY_SYSTEM + styleSummaryInstruction(outputStyle) },
      { role: 'user', content: prompt },
    ], null, mainToolScope, { internal: true });
    return reply.toolCalls?.length ? '' : reply.text;
  };


  // Flagship planner/reviewer role calls: direct complete() on ONE
  // gated model, never the chain/race, never Venice, never under a
  // manual pin or gateway (eta unknown = not idle). Time-boxed with
  // abort; any failure returns null and the harness path stands.
  // Role calls record no sticky/health success, so the flagship
  // cannot become the driver by planning well.
  const flagshipRoleCall = async (kind, system, user) => {
    if (modelManuallyChosen || cfg.gateway) return null;
    if (isCatalogueStale(catalogueLoadedAt, Date.now(), catalogueTtlMs())) {
      await refreshCatalogueIfStale().catch(() => {});
    }
    const flagship = selectIdleFlagship(models);
    const selected = flagship || (kind === 'review' ? selectWorkhorseReviewer(models) : null);
    if (!selected) return null;
    const budgetMs = kind === 'plan' ? FLAGSHIP_PLAN_BUDGET_MS
      : flagship ? FLAGSHIP_REVIEW_BUDGET_MS : WORKHORSE_REVIEW_BUDGET_MS;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), budgetMs);
    try {
      const reply = await complete(selected, [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ], process.env, [], { baseTools: false, role: 'planner', signal: ctl.signal });
      if (reply?.toolCalls?.length) return null;
      const text = String(reply?.text ?? '').trim();
      return text || null;
    } catch { return null; } finally { clearTimeout(timer); }
  };
  const flagshipPlan = async ({ prompt }) => {
    const text = await flagshipRoleCall('plan',
      'You are a planning reviewer. ' + PLAN_SCHEMA_HINT,
      String(prompt ?? '').slice(0, 4000));
    return text ? parseStructuredPlan(text) : null;
  };
  const flagshipReview = async ({ command, outputTail, changed }) => {
    const text = await flagshipRoleCall('review',
      'You are a read-only reviewer diagnosing a failed check. ' + REVIEW_SCHEMA_HINT,
      `Check: ${command}\nChanged files: ${(changed || []).join(', ')}\nOutput tail:\n${String(outputTail ?? '').slice(-6000)}`);
    return text ? parseReview(text, changed || []) : null;
  };

  /** Prompt hook handler on the session's real provider pool. */
  const promptHookRunner = async (prompt) => {
    const msgs = [
      { role: 'system', content: 'You are a hook evaluator. Follow the hook prompt exactly. Reply OK to allow, or reply with JSON {"block":true,"reason":"..."} to block.' },
      { role: 'user', content: String(prompt ?? '') },
    ];
    const reply = await completeFor(msgs, null, inToolScope([]), { internal: true });
    return reply?.toolCalls?.length ? '' : String(reply?.text ?? '');
  };
  const hookSay = (msg) => { if (msg) console.log(C.amber('  [hook] ' + msg)); };
  const runHookEventWithLog = async (event, opts = {}) => {
    try {
      const res = await runEventHooks(hooksReport.hooks, event, {
        root, sessionId: session.meta.id ?? null, promptRunner: promptHookRunner,
        onWarning: hookSay, ...opts,
      });
      for (const note of res.notes || []) console.log(C.amber('  [hook] ' + note));
      for (const status of res.statuses || []) console.log(C.dim('  [hook] ' + status));
      return res;
    } catch {
      return { event, blocked: false, reason: '', notes: [], statuses: [], context: '', warnings: [], results: [] };
    }
  };
  const startHook = await runHookEventWithLog('SessionStart', {
    payload: eventPayload({ event: 'SessionStart', sessionId: session.meta.id ?? null, cwd: root, extra: { source: 'startup' } }),
  });
  if (startHook.context) {
    projectNote += '\n\n' + startHook.context;
    refreshProjectContext();
  }
  await runHookEventWithLog('InstructionsLoaded', {
    payload: eventPayload({ event: 'InstructionsLoaded', sessionId: session.meta.id ?? null, cwd: root, reason: 'startup' }),
  });

  /** Verify-step state for this session (lib/verify.mjs). cfg.verify is
   *  'auto' (default: detect from the project), 'off', or a command. */
  const verifyState = {
    command: cfg.verify && cfg.verify !== 'auto' && cfg.verify !== 'off' ? cfg.verify : await detectVerifyCommand(root),
    enabled: cfg.verify !== 'off',
    approved: false,
    definition: await checkDefinitionSnapshot(root).catch(() => null),
  };

  if (!oneShot) {
    console.log(
      banner({
        cwd: path.basename(root),
        model: model.label,
        source: model.source,
        free: model.free,
        autoApprove: true,
      })
    );
    if (session.meta.id || session.messages.some((m) => m.role !== 'system')) {
      console.log('  ' + sessionHeadline(session));
    }
    console.log(C.dim('  /help commands · /sessions old chats · type while it works to queue the next message · ctrl-c quit'));
    const buildInfo = await readBuildInfo().catch(() => ({}));
    console.log(C.dim(`  ${formatBuildLine(buildInfo)}\n`));
    if (!args.noUpdateCheck && !isUntrackable()) {
      const update = await checkForUpdate({
        disabled: false,
        fetchImpl: (url, opts = {}) => proxyFetch(url, { ...opts, signal: AbortSignal.timeout(2_000) }),
      }).catch(() => null);
      const line = update ? (staleInstallLine(buildInfo, update) || formatUpdateLine(update)) : '';
      if (line) console.log(C.amber(`  ${line}\n`));
    }
  }

  // An outage cools down briefly. Only a rejected token needs user action.
  let gatewayRetryAt = 0;

  /**
   * A sub-agent: the `task` tool, run in a fresh context with its own step
   * budget, so a long side quest (read this repo, find X, draft Y) does not
   * fill the main conversation with its transcript. It reports back in text;
   * the main session decides what to do with that.
   */
  const runSubagent = async (taskPrompt, extraContext = '', agentDef = null, { worktreePath = null, guestAttempted = null } = {}) => {
    // A named agent gets its own instructions, tool allowlist and model; an
    // unnamed task keeps the generic sub-agent contract. buildSubagentRun is
    // pure and tested: the sub-agent's message list starts empty apart from
    // its system prompt and this one job — never the parent's history.
    const runRoot = worktreePath || root;
    const run = buildSubagentRun({
      baseSystem: SYSTEM_PROMPT + chatFilesNote(chatFiles),
      agentDef,
      prompt: taskPrompt,
      context: extraContext,
      model: resolveAgentModel(agentDef?.model, models, model),
      parentModel: model,
    });
    const sub = run.messages;
    if (agentDef?.skills?.length) sub[0].content += `\n\n## Assigned skills\nUse these skills when relevant: ${agentDef.skills.join(', ')}.`;
    if (agentDef?.mcpServers?.length) sub[0].content += `\n\n## Assigned MCP servers\nOnly use these MCP servers: ${agentDef.mcpServers.join(', ')}.`;
    if (agentDef?.memory !== 'off') {
      try {
        const subMem = await loadMemoryV2(runRoot, { home: HOME_DIR });
        if (subMem.enabled && subMem.text) sub[0].content += subMem.text;
      } catch { /* memory is optional context */ }
    }
    const subModel = run.model || model;
    const allowedTools = allowedToolsRun
      ? (run.allowedTools ? run.allowedTools.filter((t) => allowedToolsRun.includes(t)) : allowedToolsRun)
      : run.allowedTools;
    const subMcpServers = agentDef?.mcpServers?.length
      ? (mcpServers || []).filter((s) => agentDef.mcpServers.includes(s.name))
      : mcpServers;
    let subHooks;
    {
      const parsedHooks = parseAgentHooks(agentDef?.hooks);
      subHooks = parsedHooks.hooks ?? undefined;
      if (parsedHooks.error && agentDef?.hooks !== undefined && agentDef?.hooks !== null && agentDef?.hooks !== true) {
        console.log(C.amber(`  [agent] ${agentDef?.name || 'subagent'}: ${parsedHooks.error}; hooks disabled.`));
      }
    }
    const out = await turn(
      subModel,
      sub,
      rl,
      runRoot,
      // Subagents draw from the same live swarm pool as the main agent:
      // no task type is pinned to one route.
      (opts) => completeFor(sub, null, inToolScope(allowedTools),
        guestAttempted ? { ...(opts || {}), guestAttempted } : opts),
      { gateway: cfg.gateway, gatewayToken: cfg.gatewayToken },
      // No spawn: a sub-agent must not start another one, or a misbehaving
      // model can nest tasks until the step budget is the only limit.
      // Its own budget, not 8: a delegated "read this, then check that URL"
      // needs room, and it never runs longer than the main loop would.
      {
        verify: { ...verifyState, enabled: false },
        summarize,
        verbose: false,
        trace: state.trace,
        mcpServers: subMcpServers,
        mcpLoaded: mcpLoadedTools,
        runId: activeRunId || null,
        isSubagent: true,
        hooks: subHooks,
        promptRunner: promptHookRunner,
        reconSettings: currentRecon,
        isReconActive: reconActiveNow,
        reconState: reconSession,
        maxSteps: subagentStepBudget({ parent: MAX_STEPS }),
        startBackend: ensureLocalRecon,
        autoContinue: false,
        // A sub-agent turn never touches the parent's task checkpoint:
        // it neither resumes it nor clears it, and it writes none of
        // its own into the parent's workspace.
        isSubagent: true,
        narration: false,
        // Enforced in the turn loop before hooks/approvals/dispatch. A run
        // restriction is inherited: a sub-agent can narrow it further but
        // never escape it.
        allowedTools,
        disallowedTools: Array.isArray(agentDef?.disallowedTools) ? agentDef.disallowedTools : null,
        agentName: run.agentName,
        effort: agentDef?.effort ?? null,
        permissionMode, permissionAllow, permissionDeny,
        // A sub-agent never prompts: a call outside its mode/allow rules is
        // denied and reported, so it can finish its report without a TTY.
        isTTY: false,
        destructiveMode: 'allow',
        timeouts,
        usageLedger,
        sessionId: session.meta.id ?? null,
        onChanged: noteChanged,
        maxTurns: agentDef?.maxTurns ?? args.maxTurns ?? null,
        stopHookMaxBlocks: Math.max(1, Math.min(Number(agentDef?.maxTurns) || 4, 8)),
      }
    );
    const report = typeof out === 'string' ? out : String(out?.text ?? '');
    return report.trim().slice(0, 4000) || 'The sub-agent returned nothing.';
  };

  const subagentRunner = async (job, meta = {}) => {
    const resolved = resolveSpawnAgent(namedAgents, job.agent);
    if (resolved.error) throw new Error(resolved.error);
    const wtPath = meta?.worktree?.ok && meta.worktree.isolated ? meta.worktree.path : null;
    return runSubagent(job.prompt, job.context || '', resolved.def,
      { worktreePath: wtPath, guestAttempted: job.guestAttempted || null });
  };
  const onSubagentEvent = async (ev) => {
    const payload = ev.type === 'start'
      ? eventPayload({ event: 'SubagentStart', sessionId: session.meta.id ?? null, cwd: root, agent: ev.job.agent || null, task: ev.id, extra: { prompt: String(ev.job.prompt || '').slice(0, 1000) } })
      : eventPayload({ event: 'SubagentStop', sessionId: session.meta.id ?? null, cwd: root, agent: ev.job.agent || null, task: ev.id, error: ev.ok ? '' : String(ev.error || ''), extra: { summary: String(ev.summary || '').slice(0, 4000), ok: ev.ok !== false } });
    await runHookEventWithLog(ev.type === 'start' ? 'SubagentStart' : 'SubagentStop', { payload });
  };
  const backgroundResults = [];
  taskManager = createTaskManager({
    runOne: subagentRunner,
    root,
    concurrency: DEFAULT_SUBAGENT_CONCURRENCY,
    worktrees: true,
    onEvent: onSubagentEvent,
    onDone: (task) => {
      backgroundResults.push(task);
      if (!args.json && !oneShot) {
        console.log(C.dim(`\n  [tasks] ${task.id} ${task.status}${task.agent ? ` (${task.agent})` : ''} — /tasks lists the result`));
      }
    },
  });
  const spawnBatch = async (jobs, { background = false } = {}) => {
    // Audit 478: one captured guest scope for the whole batch,
    // taken at spawn, shared by every job in it.
    const guestAttempted = turnGuestAttempted;
    const normalized = (Array.isArray(jobs) ? jobs : []).map((j) => ({
      prompt: String(j?.prompt || '').trim(), context: String(j?.context || '').trim(), agent: j?.agent ? String(j.agent) : null,
      guestAttempted,
    })).filter((j) => j.prompt);
    if (!normalized.length) return 'task tasks needs at least one job with a prompt.';
    for (const j of normalized) {
      const resolved = resolveSpawnAgent(namedAgents, j.agent);
      if (resolved.error) return resolved.error;
    }
    const atMost = Math.min(DEFAULT_SUBAGENT_CONCURRENCY, normalized.length);
    if (background) {
      const started = normalized.map((j) => taskManager.start(j));
      return `Started ${started.length} background sub-agent task(s): ${started.map((t) => `${t.id}${t.agent ? ` (${t.agent})` : ''}`).join(', ')}. Results arrive later; /tasks lists them.`;
    }
    const batch = await runSubagentBatch({
      jobs: normalized, runOne: subagentRunner, root,
      concurrency: atMost, worktrees: true, onEvent: onSubagentEvent,
    });
    return formatBatchSummaries(batch);
  };

  /**
   * Commit the workspace after a long run. Local only — never a push — and a
   * --ask one-shot (read-only by construction) declines it like any other
   * write. Reports the real git result instead of claiming success.
   */
  const tryCommit = async (objective) => {
    const message = commitMessageFor(objective);
    // Auto-approve only: committing is never skipped for mode reasons.

    console.log('\n' + toolHeader('commit', message));
    const result = commitWorkspace(root, { message });
    if (result.committed) {
      console.log(toolResult(`committed ${result.sha || '(sha unavailable)'} · ${result.files.length} path(s)`, { ok: true }));
      for (const line of result.files.slice(0, 8)) console.log(C.dim(`  ${line}`));
      if (result.files.length > 8) console.log(C.dim(`  … +${result.files.length - 8} more`));
    } else if (result.reason === 'clean') {
      console.log(C.dim('  [commit] nothing to commit: the workspace is already clean.'));
    } else if (result.reason === 'not-a-repo') {
      console.log(C.dim('  [commit] skipped: not a git repository.'));
    } else {
      console.log(C.red(`  [commit] failed: ${oneLine(result.detail || 'git commit failed', 300)}`));
    }
    return result;
  };

  /**
   * Autopilot: one objective, many turns, a wall-clock budget, and an explicit
   * stop marker. Each cycle is one bounded turn (40 tool steps, no inner
   * continuation windows), so the budget is checked at useful intervals and
   * completed work is persisted between cycles. This is the outer loop
   * OpenClaw-style long tasks need; turn() already owns the inner one.
   */
  const runAutopilot = async (objective, budgetMs) => {
    if (messages[0]?.role === 'system') {
      messages[0] = { ...messages[0], content: withAutopilotNote(messages[0].content, true) };
    }
    // Flow-scoped approval: inside a multi-stage autopilot run, commands and
    // research are always approved, so no approval prompt stalls the flow.
    // In-memory only, per-run: nothing is saved to the session or config,
    // and deny rules still win.
    const approval = flowApproval();
    if (!isFlowApproval(approval)) throw new Error('flowApproval() returned an invalid approval');
    console.log(C.dim(`  [autopilot] flow approval: ${approval.note}`));
    try {
      const reasoning = await prepareReasoning(objective, messages, { quiet: true });
      console.log(C.dim(`  [autopilot] goal: ${oneLine(objective, 160)}`));
      console.log(C.dim(`  [autopilot] budget ${formatDuration(budgetMs)} · TASK COMPLETE or BLOCKED ends it early`));
      const sharedBudget = createSharedAutopilotBudget();
      // Content-hash baselines (audit436): verified/progressed mean the
      // file content actually changed, not merely exists / was touched.
      // Objective baseline stays at run start; progress baseline advances
      // each cycle so the same change counts once.
      const objectiveBaseline = snapshotObjectiveFiles(objective, root);
      const progressBaseline = snapshotWorkspaceEvidence(root);
      for (const [name, entry] of objectiveBaseline) progressBaseline.set(name, entry);
      const priorCycleAnswers = [];
      const result = await runAutopilotLoop({
        budgetMs,
        objective,
        runCycle: async ({ cycle, remainingMs, deadline }) => {
          if (cycle > 1) {
            console.log(C.dim(`\n  [autopilot] cycle ${cycle} · ${formatDuration(remainingMs)} left`));
            messages.push({ role: 'user', content: autopilotContinuation({ cycle, remainingMs, objective }) });
          }
          const before = messages.length;
          let cycleAnswer = null;
          // The wall-clock budget is enforced INSIDE the turn, not just
          // between cycles: the AbortController fires at the deadline and
          // the turn stops on it (runTurn checks agent.deadlineMs before
          // every model/tool call, and the signal aborts an in-flight
          // completion). A running tool is never killed — the turn stops
          // after it returns, so nothing keeps mutating files after the
          // budget is spent.
          const cycleAgent = {
            verify: verifyState,
            summarize,
            verbose: state.verbose,
            trace: state.trace,
            mcpServers,
            mcpLoaded: mcpLoadedTools,
            reconSettings: currentRecon,
            isReconActive: reconActiveNow,
            reconState: reconSession,
            startBackend: ensureLocalRecon,
            spawn: spawnAgent,
            spawnBatch,
            hooks: hooksReport.hooks,
            promptRunner: promptHookRunner,
            stopHookMaxBlocks: 6,
            qualityGates: !args.scripted, vaultStoreDetected: async (item) => (await ensureVaultOpen()) ? vault().storeDetected(item) : null, escalateRoute,
            memoryState,
            permissionMode, permissionAllow: withApproveCommands(permissionAllow), permissionDeny, isTTY: process.stdin.isTTY === true, todos, onTodos: setTodos, rewind: rewindStore,
            destructiveMode: approval.destructive,
            checkpoint: persist,
            reasoning,
            usageLedger,
            autoContinue: false,
            suppressSummary: true,
            autopilot: true,
            sharedBudget,
            narration: false,
            sessionId: session.meta.id ?? null,
            statelessOneShot: oneShot && !session.meta.id,
            oneShot: true,
            onChanged: noteChanged,
            allowedTools: allowedToolsRun,
            maxTurns: args.maxTurns ?? null,
            deadlineMs: deadline,
            swarmModuleRoutes: () => sessionSwarmHealth.order(
              models.filter((m) => m && !isGuestModel(m) &&
                (m.provider === 'freeai' || m.provider === 'horde')),
              { taskKind: 'general' }),
            swarmModuleWrite: (route, msgs, opts = {}) => complete(route, msgs, process.env, [], {
              baseTools: false, signal: opts.signal, timeouts, verbose: false, maxTokens: opts.maxTokens, onHordeJob: opts.onHordeJob, onJobId: opts.onJobId, resumeHordeJobId: opts.resumeHordeJobId,
            }),
          };
          const ctl = new AbortController();
          const budgetTimer = setTimeout(() => ctl.abort(), Math.max(0, remainingMs));
          cycleAgent.abortSignal = ctl.signal;
          const previousSignal = activeTurnSignal;
          const previousAbort = activeTurnAbort;
          activeTurnSignal = ctl.signal;
          activeTurnAbort = ctl;
          try {
            cycleAnswer = await turn(model, messages, rl, root, (opts) => completeFor(messages, null, mainToolScope, opts), {
              gateway: cfg.gateway,
              gatewayToken: cfg.gatewayToken,
            }, cycleAgent);
          } catch (err) {
            logFailureDetail(root, 'autopilot-cycle', err);
            console.log(C.red(`  [autopilot] cycle ${cycle} failed: ${safeFailureLine(err, { action: 'cycle failed' })}`));
          } finally {
            clearTimeout(budgetTimer);
            activeTurnSignal = previousSignal;
            activeTurnAbort = previousAbort;
          }
          await persist();
          // Evidence, not claims (audit436/448): progressed = passed
          // check, a claimed file whose content changed vs baseline,
          // or (answer-only objective) a distinct substantive answer;
          // touch-only and paraphrase do not reset no-progress.
          // verified = objective file changed, verification passed, a
          // verified_answer paired with a recorded passed check or
          // deterministic lane evidence, or an answer-only TASK
          // COMPLETE with a grounding pass. verified_answer alone is
          // partial, never verified.
          const evidence = autopilotEvidence({
            objective,
            root,
            objectiveBaseline,
            progressBaseline,
            summaryFiles: cycleAgent.metrics?.summaryFiles,
            summaryChecks: cycleAgent.metrics?.summaryChecks,
            verification: cycleAgent.metrics?.verification,
            stopReason: cycleAgent.metrics?.stopReason,
            answer: cycleAnswer,
            priorAnswers: priorCycleAnswers,
            grounding: cycleAgent.metrics?.grounding ?? 'off',
            groundingIssues: cycleAgent.metrics?.groundingIssues,
            deterministicLane: cycleAgent.metrics?.deterministicLane,
            laneEvidence: cycleAgent.metrics?.laneEvidence,
            finishCheck: cycleAgent.metrics?.finishCheck,
          });
          for (const [name, entry] of evidence.current) progressBaseline.set(name, entry);
          if (typeof cycleAnswer === 'string' && cycleAnswer.trim()) priorCycleAnswers.push(cycleAnswer);
          return {
            answer: typeof cycleAnswer === 'string' ? cycleAnswer : null,
            progressed: evidence.progressed,
            deterministicProgressed: evidence.deterministicProgressed,
            answerProgressed: evidence.answerProgressed,
            verified: evidence.verified,
            answerOnly: evidence.answerOnly,
            groundingOk: evidence.groundingOk,
            groundingState: evidence.groundingState,
            verdict: evidence.verdict,
            partial: evidence.partial,
            budgetSpent: cycleAgent.metrics?.stopReason === 'budget',
            interrupted: ['cancelled', 'provider_wait_limit'].includes(cycleAgent.metrics?.stopReason)
              ? cycleAgent.metrics.stopReason : null,
          };
        },
      });
      const labels = {
        complete: 'goal complete',
        budget: 'time budget reached — work is left undone',
        blocked: `blocked: ${result.blocked}`,
        stalled: 'stopped: the last cycle made no progress',
        'answer-progress-ceiling': result.groundingUnverified
          ? `stopped partial, grounding unverified: ungrounded answer-progress ceiling (${result.answerProgressCeiling}) reached without a grounding pass or verified completion`
          : `stopped partial: answer-only progressed-cycle ceiling (${result.answerProgressCeiling}) reached without a verified completion`,
        'completed-grounding-unverified': 'completed, grounding unverified (grounding gate did not run; not verified)',
        cancelled: 'cancelled',
        provider_wait_limit: 'provider wait limit reached',
        'cycle-limit': `stopped after ${result.cycles.length} cycles`,
        error: safeFailureLine(result.error, { action: 'stopped on an error' }),
      };
      console.log(
        C.dim(
          `\n  [autopilot] ${labels[result.reason] || result.reason} · ${result.cycles.length} cycle(s) · ${formatDuration(
            result.endedAt - result.startedAt
          )}`
        )
      );
      return { ...result, reasoning };
    } finally {
      // The goal note belongs to this run, not to the next user message in
      // the same REPL session.
      if (messages[0]?.role === 'system') {
        messages[0] = { ...messages[0], content: withAutopilotNote(messages[0].content, false) };
      }
    }
  };

  /** Start an autopilot run from the REPL, then commit it when it ends. */
  const startAutopilot = async (objective, budgetMs) => {
    // The matched skills ride in the objective message itself, not just
    // the system prompt — small models skim the system prompt.
    const userSkillNote = await skillsUserNote(root, objective);
    messages.push({ role: 'user', content: objective + userSkillNote });
    await persist();
    startQueueCapture();
    try {
      const run = await runAutopilot(objective, budgetMs);
      await persist();
      if (!args.noCommit && typeof run.lastAnswer === 'string' && (run.complete || run.reason === 'budget')) {
        await tryCommit(objective);
      }
      return run;
    } finally {
      stopQueueCapture();
    }
  };

  // One prompt, no REPL. Exit 0 only when the turn actually produced an
  // answer, so `termux-code -p ...` is usable from a script.
  if (oneShot) {
    const inputMeta = { source: promptSource, receivedChars: promptReceivedChars };
    // Secrets pasted into a one-shot prompt are vaulted/redacted before
    // anything else reads the prompt.
    if (prompt && /^\/(?:secret|vault)(?:\s|$)/.test(prompt.trim())) {
      await handleSecretCommand(prompt.trim());
      activeVault?.lock();
      return;
    }
    if (prompt && await handleSecretAsk(prompt.trim())) {
      activeVault?.lock();
      return;
    }
    if (prompt) {
      prompt = await scanPromptSecrets(prompt);
    }
    inputMeta.promptChars = prompt ? [...prompt].length : 0;
    inputMeta.utf16Chars = prompt ? prompt.length : 0;
    if (args.verbose) console.error(C.dim(`  [input] received ${inputMeta.receivedChars} chars via ${inputMeta.source} · prompt ${inputMeta.promptChars} chars`));
    if (prompt) {
      try {
        activeBigPrompt = await stageBigPrompt(prompt, root);
      } catch (err) {
        logFailureDetail(root, 'prompt-staging', err);
        return startupFailure('prompt_staging_failed', safeFailureLine(err, { action: 'The huge prompt could not be saved intact' }), {
          hint: 'The huge prompt could not be kept intact on disk. No model call was made so the task text cannot be silently cut.',
        });
      }
      if (activeBigPrompt) {
        let priorTaskState = false;
        try {
          const priorBuild = await readBuildState(root);
          if (priorBuild && (checkpointRelates({ prompt: priorBuild.prompt || '' }, prompt) || isSameTaskPrompt(priorBuild.prompt || '', prompt))) {
            priorTaskState = true;
          }
          if (!priorTaskState) {
            const priorCheckpoint = await readTaskCheckpoint(root, session.meta.id ?? null);
            if (priorCheckpoint && checkpointRelates(priorCheckpoint, prompt)) priorTaskState = true;
          }
        } catch { /* fresh task when prior state cannot be read */ }
        // A resumed task whose staged prompt was already ingested before the
        // route failure continues from its checkpoint/build state; never send
        // or stage the 100k prompt as a fresh request again.
        if (priorTaskState) activeBigPrompt.ingested = true;
        inputMeta.stagedPath = activeBigPrompt.path;
        inputMeta.stagedOutline = activeBigPrompt.outlinePath;
        inputMeta.sha256 = activeBigPrompt.sha256;
        inputMeta.stagedExact = true;
        inputMeta.fullPromptOnDisk = true;
        inputMeta.reusedStagedPrompt = activeBigPrompt.reused === true;
        inputMeta.sections = activeBigPrompt.sections.length;
        try {
          const priorPhase = await readPhaseCheckpoint(root, activeBigPrompt.baseDir || '');
          if (!priorPhase || priorPhase.promptSha !== activeBigPrompt.sha256) {
            await writePhaseCheckpoint(root, {
              promptSha: activeBigPrompt.sha256,
              baseDir: activeBigPrompt.baseDir || '',
              phase: activeBigPrompt.currentPhase || '',
              completed: [],
              readSections: [],
              files: [],
              commands: [],
              phasesCompleted: [],
              next: nextPhaseFor({ deliverables: activeBigPrompt.deliverables || [], completed: [], readSections: [], canaries: activeBigPrompt.canaries || [], phases: activeBigPrompt.phases || [], completedPhases: [] }),
            }, activeBigPrompt.baseDir || '');
          }
        } catch { /* phase checkpoint is best-effort recovery state */ }
        inputMeta.lineReadsMayClip = activeBigPrompt.lineReadsMayClip;
        inputMeta.limitWarning = `prompt is ${activeBigPrompt.chars} chars (limit ${BIG_PROMPT_THRESHOLD}); exact text kept at ${activeBigPrompt.path} and sent to small-context routes as a pinned path + outline; the model reads bounded sections on demand`;
        if (activeBigPrompt.reused && activeBigPrompt.ingested) {
          console.error(C.dim(`  [input] staged prompt already ingested on disk at ${activeBigPrompt.path}; continuing from the checkpoint without re-staging`));
        } else {
          console.error(C.dim(`  [input] full prompt staged at ${activeBigPrompt.path} (${activeBigPrompt.chars} chars, ${activeBigPrompt.sections.length} sections)${activeBigPrompt.reused ? ' (reused exact copy)' : ''}`));
        }
        console.error(C.dim(`  [input] warning: ${inputMeta.limitWarning}`));
        if (inputMeta.lineReadsMayClip) {
          console.error(C.amber('  [input] Long lines are saved intact, but a line-based read can clip them. Exact staging does not mean the model read the entire prompt.'));
        }
        if (promptSource === 'argv') {
          console.error(C.dim('  [input] warning: large prompt came through argv; argv limits vary by shell/OS. Pipe it through stdin instead.'));
        }
      } else {
        inputMeta.stagedExact = false;
        inputMeta.fullPromptOnDisk = false;
      }
    }
    const userPromptHook = await runHookEventWithLog('UserPromptSubmit', {
      payload: eventPayload({ event: 'UserPromptSubmit', sessionId: session.meta.id ?? null, cwd: root, text: String(prompt ?? '').slice(0, 4000) }),
    });
    if (userPromptHook.blocked) {
      console.error(C.amber('  [hook] UserPromptSubmit blocked: ' + userPromptHook.reason));
      process.exitCode = 1;
      return;
    }
    if (userPromptHook.context) {
      prompt = appendTextToContent(prompt, '\n\n[UserPromptSubmit hook]\n' + userPromptHook.context);
      oneShotContent = appendTextToContent(oneShotContent, '\n\n[UserPromptSubmit hook]\n' + userPromptHook.context);
    }
    const startedAt = Date.now();
    let answer = null;
    let autopilot = null;
    let commit = null;
    let reasoning;
    const metrics = {};
    // The matched skills ride in the prompt message itself, not just the
    // system prompt — small models skim the system prompt and ignore the
    // inlined bodies there (live 2026-12-02).
    // A brand prompt asks for an interview. A one-shot run has nobody to
    // answer it, so use the brief already in the workspace when there is one;
    // otherwise the questions are the answer and the hint names the brief
    // file (live benchmark, case 10).
    let brandQuestions = brandInterview(prompt);
    if (brandQuestions) {
      const brief = await findBrandBrief(root);
      if (brief) {
        prompt += `\n\nThe five interview answers are already in ${brief.rel}. Use them; do not interview again.`;
        brandQuestions = null;
        console.log(C.dim(`  [brand] using the brief in ${brief.rel}; no interview needed`));
      }
    }
    const oneShotSkillNote = await skillsUserNote(root, prompt);
    let oneShotContent = prompt + oneShotSkillNote;
    if (!/^\/[a-z][\w-]*(?:\s|$)/i.test(prompt)) {
      try {
        const prepared = await preparePromptAttachments(prompt, root, model, sessionAttachments);
        if (prepared.attachments.length) {
          prompt = prepared.prompt;
          oneShotContent = appendTextToContent(prepared.content, oneShotSkillNote);
          for (const note of prepared.notes) (args.json ? console.error : console.log)(C.dim(`  [attach] ${note}`));
        }
      } catch (err) {
        logFailureDetail(root, 'attachment', err);
        return startupFailure('attachment_failed', safeFailureLine(err, { action: 'The attachment could not be read' }), {
          hint: 'Use a PNG/JPEG/GIF/WebP/PDF path from this workspace. The attachment was not sent.',
        });
      }
    }
    // Per-chat manifest.txt / AGENTS.md, same recognition as the REPL:
    // headed content saves automatically for this chat, "set ..." works,
    // a pending set from an earlier --session run takes this prompt as
    // the content, and a passing mention saves nothing. With no task
    // text left over, the confirmation is the answer and no model runs.
    let chatFileAnswer = null;
    if (!/^\/[a-z][\w-]*(?:\s|$)/i.test(prompt)) {
      if (/^@(?:\.\/)?(?:manifest\.txt|agents\.md)(?:\s|$)/i.test(prompt.trim())) {
        const mentioned = await expandFileMention(prompt.trim(), root).catch(() => null);
        if (mentioned) {
          prompt = mentioned.prompt;
          oneShotContent = prompt + oneShotSkillNote;
        }
      }
      const parsedChatFile = parseChatFileInput(prompt, {
        pending: chatFiles.pending,
        pendingWorkspaceFile: chatFiles.pendingWorkspaceFile,
      });
      if (parsedChatFile) {
        const { lines, rest } = await applyChatFileParse(parsedChatFile);
        for (const line of lines) console.error(C.dim('  ' + line));
        if (!rest) {
          chatFileAnswer = lines.join('\n');
          brandQuestions = null;
        } else {
          prompt = rest;
          oneShotContent = typeof oneShotContent === 'string' ? rest + oneShotSkillNote : oneShotContent;
          brandQuestions = brandInterview(prompt);
          if (brandQuestions) {
            const brief = await findBrandBrief(root);
            if (brief) {
              prompt += `\n\nThe five interview answers are already in ${brief.rel}. Use them; do not interview again.`;
              if (typeof oneShotContent === 'string') oneShotContent = prompt + oneShotSkillNote;
              brandQuestions = null;
            }
          }
        }
      }
    }
    messages.push({ role: 'user', content: oneShotContent });
    await persist();
    if (headlessStream) {
      const toolNames = [
        ...TOOL_SCHEMA.map((t) => t.name),
        ...mcpToolsOAI.map((t) => t.function?.name || t.name).filter(Boolean),
      ];
      const visible = mainToolScope ? toolNames.filter(mainToolScope) : toolNames;
      headlessStream.init({
        model,
        tools: [...new Set(visible)],
        sessionId: session.meta.id || null,
        cwd: root,
        permissionMode,
      });
      headlessStream.phase('running', { run_id: activeRunId || null });
    }
    // One-shot Ctrl-C must stop a pending request and its child processes too.
    let oneShotCtl = new AbortController();
    activeTurnAbort = oneShotCtl;
    beginGuestTurn(); // audit 476: new user turn, fresh guest scope
    const buildBudgetMs = args.autopilot ? null : resolveBuildBudgetMs({
      seconds: args.buildBudget, env: process.env, bigBuild: hasDeliverableContract(prompt) ? false : detectBigBuild(prompt).needed,
      hugeInput: Number(inputMeta.receivedChars || 0) >= BIG_PROMPT_THRESHOLD || Boolean(activeBigPrompt),
      chars: Number(inputMeta.promptChars || 0),
    });
    const buildDeadlineMs = buildBudgetMs ? startedAt + buildBudgetMs : null;
    let buildBudgetTimer = null;
    const resetAbortSignalForSlice = (ms) => {
      if (buildBudgetTimer) clearTimeout(buildBudgetTimer);
      buildBudgetTimer = null;
      const ctl = new AbortController();
      oneShotCtl = ctl;
      activeTurnAbort = ctl;
      activeBuildDeadlineMs = Number.isFinite(ms) && ms > 0 ? Date.now() + ms : null;
      if (Number.isFinite(ms) && ms > 0) {
        buildBudgetTimer = setTimeout(() => {
          try { ctl.abort(new Error('build wall-clock budget reached')); } catch { /* already aborted */ }
        }, ms);
        buildBudgetTimer.unref?.();
      }
      return ctl.signal;
    };
    activeBuildDeadlineMs = buildDeadlineMs;
    if (buildDeadlineMs !== null) {
      buildBudgetTimer = setTimeout(() => {
        try { oneShotCtl.abort(new Error('build wall-clock budget reached')); } catch { /* already aborted */ }
      }, Math.max(0, buildDeadlineMs - Date.now()));
      buildBudgetTimer.unref?.();
    }
    // On SIGTERM the signal handler flushes checkpoints, prints the report,
    // then calls this so --output-format json/stream-json still gets a final
    // result object whose completion state matches the report.
    const signalResult = async (signalMetrics = metrics, { signal = 'SIGTERM' } = {}) => {
      const m = signalMetrics || metrics || {};
      const cs = completionState(m);
      const durationMs = Date.now() - startedAt;
      const signalError = m.reportError || `stopped by ${signal} before finishing; checkpoint kept; resume from it when ready`;
      if (headlessStream) headlessStream.phase('stopped', { signal, completion_state: cs.state });
      if (outputFormat === 'json') {
        stdoutWrite(JSON.stringify({
          ok: false,
          input: inputMeta,
          answer: null,
          model: model.id,
          provider: model.provider,
          source: model.source,
          steps: metrics.maxSteps ?? reasoning?.maxSteps ?? null,
          stepBudget: metrics.maxSteps ?? reasoning?.maxSteps ?? null,
          durationMs,
          turns: Number(metrics.completionCalls) || 1,
          costUsd: null,
          execution: { ...metrics, reportPrompt: undefined, externalEffects: Array.isArray(metrics.externalEffects) ? metrics.externalEffects : [] },
          outcome: turnOutcome(metrics),
          completionState: cs.state,
          completion: {
            state: cs.state,
            label: cs.label,
            verified: cs.state === 'verified',
            unmet: cs.unmet,
            verifiedBy: cs.verifiedBy || null,
          },
          unmetRequirements: cs.unmet,
          reasoning: reasoning?.effort ?? null,
          savedSession: session.meta.id || null,
          autopilot: null,
          commit: null,
          interruptedBy: signal,
          error: signalError,
        }));
      } else if (outputFormat === 'stream-json' && headlessStream) {
        headlessStream.result({
          ok: false,
          answer: null,
          costUsd: null,
          durationMs,
          numTurns: Number(metrics.completionCalls) || 1,
          sessionId: session.meta.id || null,
          model,
          stopReason: metrics.stopReason || 'cancelled',
          completionState: cs.state,
          completion: {
            state: cs.state,
            label: cs.label,
            verified: cs.state === 'verified',
            unmet: cs.unmet,
            verifiedBy: cs.verifiedBy || null,
          },
          unmetRequirements: cs.unmet,
          usage: metrics.usage || null,
          cost_usd: null,
          total_cost_usd: null,
          error: signalError,
          interruptedBy: signal,
        });
      }
      if (runTracking && activeRunId) {
        await finalizeRun({
          root,
          runId: activeRunId,
          state: 'stopped',
          completionState: cs.state,
          exitCode: signalExitCode(signal),
          finalPayload: {
            type: 'result', subtype: 'error', is_error: true, ok: false, answer: null,
            completionState: cs.state,
            completion: {
              state: cs.state, label: cs.label, verified: cs.state === 'verified',
              unmet: cs.unmet, verifiedBy: cs.verifiedBy || null,
            },
            stopReason: metrics.stopReason || 'cancelled',
            error: signalError, interruptedBy: signal,
            writes: activeAuditTrail ? activeAuditTrail.summaryLine() : null,
            auditRunId: activeRunId,
            runId: activeRunId,
          },
          error: signalError,
          sessionId: session.meta.id || null,
        }).catch(() => null);
      }
    };
    try {
      if (chatFileAnswer) {
        answer = chatFileAnswer;
        reasoning = { effort: 'local', maxSteps: 0 };
        Object.assign(metrics, { completionCalls: 0, toolResults: 0, verification: 'not_run', stopReason: 'chat_file_saved', summaryFiles: [], summaryChecks: [], summaryPlan: [], summaryPrinted: true });
        messages.push({ role: 'assistant', content: answer });
        if (headlessStream) headlessStream.assistant(answer);
      } else if (brandQuestions) {
        // The interview is the answer for this turn: a one-shot run has
        // nobody to answer it. It is reported as awaiting input, and the
        // hint names the way to skip it (a brief file in the workspace).
        answer = brandQuestions;
        reasoning = { effort: 'local', maxSteps: 0 };
        Object.assign(metrics, { completionCalls: 0, toolResults: 0, verification: 'not_run', stopReason: 'awaiting_brand_brief', summaryFiles: [], summaryChecks: [], summaryPlan: [], summaryPrinted: false, searchGap: null });
        messages.push({ role: 'assistant', content: answer });
        if (headlessStream) headlessStream.assistant(answer);
        console.log(C.dim('  Put the five answers in brief.md to have them used automatically in a one-shot run.'));
      } else if (args.autopilot) {
        autopilot = await runAutopilot(prompt, args.forMs ?? AUTOPILOT_DEFAULT_MS);
        reasoning = autopilot.reasoning;
        answer = autopilot.lastAnswer;
        // A run that used its whole budget still produced reviewable work;
        // a blocked or stalled one did not reach a state worth committing.
        if (
          !args.noCommit &&
          typeof answer === 'string' &&
          (autopilot.complete || autopilot.reason === 'budget')
        ) {
          commit = await tryCommit(prompt);
        }
      } else {
        reasoning = await prepareReasoning(prompt);
        if (!allowedToolsRun) activeTaskToolScope = taskToolScope(prompt);
        answer = await turn(model, messages, rl, root, (opts) => completeFor(messages, null, mainToolScope, opts), {
          gateway: cfg.gateway,
          gatewayToken: cfg.gatewayToken,
        }, { promptContext: activeBigPrompt, verify: verifyState, summarize, verbose: args.verbose || state.verbose, compactProgress: true, trace: state.trace, mcpServers, mcpLoaded: mcpLoadedTools, reconSettings: currentRecon, isReconActive: reconActiveNow, reconState: reconSession, startBackend: ensureLocalRecon, session: sessionCommands, spawn: spawnAgent, spawnBatch, hooks: hooksReport.hooks, promptRunner: promptHookRunner, stopHookMaxBlocks: 6, qualityGates: !args.scripted, vaultStoreDetected: async (item) => (await ensureVaultOpen()) ? vault().storeDetected(item) : null, escalateRoute, memoryState, permissionMode, permissionAllow, permissionDeny, isTTY: process.stdin.isTTY === true, todos, onTodos: setTodos, rewind: rewindStore, debugTools: args.debugTools === true, timeouts, abortSignal: oneShotCtl.signal, resetAbortSignalForSlice, deadlineMs: buildDeadlineMs, buildBudgetMs, onSlow: ({ elapsedMs }) => console.log(C.dim(`  [wait] tool running ${Math.max(1, Math.round(elapsedMs / 1000))}s · ctrl-c to stop`)), destructiveMode: 'allow', checkpoint: persist, reasoning, metrics, usageLedger, sessionId: session.meta.id ?? null, runId: activeRunId || null, statelessOneShot: !session.meta.id, oneShot: oneShotActive, narration: true, narrationController: narration, queuedCount: () => 0, allowedTools: allowedToolsRun, maxTurns: args.maxTurns ?? null, onChanged: noteChanged, stream: headlessStream, todos, archiveContext, onContextCompacted, signalResult,
          swarmModuleRoutes: () => sessionSwarmHealth.order(
            models.filter((m) => m && !isGuestModel(m) &&
              (m.provider === 'freeai' || m.provider === 'horde')),
            { taskKind: 'general' }),
          swarmModuleWrite: (route, msgs, opts = {}) => complete(route, msgs, process.env, [], {
            baseTools: false, signal: opts.signal, timeouts, verbose: false, maxTokens: opts.maxTokens, onHordeJob: opts.onHordeJob, onJobId: opts.onJobId, resumeHordeJobId: opts.resumeHordeJobId,
          }) });
        if (args.commit && !args.noCommit && typeof answer === 'string') commit = await tryCommit(prompt);
      }
    } finally {
      if (buildBudgetTimer) clearTimeout(buildBudgetTimer);
      activeTurnAbort = null;
      activeBuildDeadlineMs = null;
      activeTaskToolScope = null;
      oneShotActive = false;
      activeBigPrompt = null;
    }
    inputMeta.contextCompactions = Number(metrics.contextCompactions || 0);
    inputMeta.originalPromptPreserved = prompt && inputMeta.stagedExact
      ? (inputMeta.contextCompactions ? Boolean(metrics.originalPromptPreserved) : true)
      : null;
    await persist();
    const outcome = autopilot ? null : turnOutcome(metrics);
    // A refusal-like reply is the model's answer like any other text.
    const ok = typeof answer === 'string' && process.exitCode !== 130;
    // A failed ending that returned null held its explanation back from
    // the progress stream; show it once here (stderr in one-shot mode,
    // so stdout stays the answer/events only).
    if (!ok && metrics.suppressedAnswer) console.log('\n' + metrics.suppressedAnswer);
    const ledger = usageLedger.snapshot();
    const costUsd = ledger.turns ? ledger.cost_usd : estimateCostUsd(model, metrics.usage);
    const durationMs = Date.now() - startedAt;
    const numTurns = Number(ledger.turns) || Number(metrics.completionCalls) || (autopilot?.cycles?.length ?? 0) || 1;
    const completion = completionState(metrics || {});
    // Final answer: short and plain, promise lines removed, and "Done"
    // only when the independent check actually passed.
    const awaitingUser = ['awaiting_design_input', 'awaiting_brand_brief'].includes(completion.state) ||
      /^awaiting_(?:brand_brief|design_input)$/.test(String(metrics.stopReason || ''));
    const finalAnswer = typeof answer === 'string' && !awaitingUser && metrics.localLane !== true
      ? formatFinalReply(answer, {
          verified: completion.state === 'verified',
          missing: completion.unmet,
          task: !metrics.plainChat && (hasDoneClaim(answer) || completion.state === 'verified'),
        })
      : answer;
    // Autopilot is complete only on its own verified goal marker; a
    // non-complete ending with a late answer (budget, stalled, blocked)
    // must still exit nonzero for scripts and unattended callers.
    const runExitCode = autopilot
      ? ((ok && autopilot.complete) ? 0 : 1)
      : ((ok && completion.state === 'verified' && metrics.finishCheck?.ok !== false) ? 0 : 1);
    if (headlessStream) {
      headlessStream.phase('finalizing', { completion_state: completion.state });
    }
    if (outputFormat === 'json') {
      stdoutWrite(
        JSON.stringify({
          ok,
          input: inputMeta,
          answer: ok ? finalAnswer : null,
          model: model.id,
          provider: model.provider,
          source: model.source,
          steps: reasoning.maxSteps, // backward-compatible configured budget
          stepBudget: reasoning.maxSteps,
          durationMs,
          turns: numTurns,
          costUsd,
          writes: activeAuditTrail ? activeAuditTrail.summaryLine() : null,
          auditRunId: activeAuditTrail?.runId || null,
          execution: autopilot ? null : { ...metrics, reportPrompt: undefined },
          outcome,
          completionState: completion.state,
          completion: {
            state: completion.state,
            label: completion.label,
            verified: completion.state === 'verified',
            unmet: completion.unmet,
            verifiedBy: completion.verifiedBy || null,
          },
          unmetRequirements: completion.unmet,
          reasoning: reasoning.effort,
          savedSession: session.meta.id || null,
          autopilot: autopilot
            ? {
                reason: autopilot.reason,
                complete: autopilot.complete,
                blocked: autopilot.blocked,
                cycles: autopilot.cycles.length,
                budgetMs: autopilot.budgetMs,
                elapsedMs: autopilot.endedAt - autopilot.startedAt,
              }
            : null,
          commit: commit
            ? {
                committed: Boolean(commit.committed),
                sha: commit.sha || null,
                reason: commit.reason || null,
                files: Array.isArray(commit.files) ? commit.files.length : 0,
              }
            : null,
        })
      );
    }
    if (outputFormat === 'stream-json') {
      headlessStream.result({
        ok,
        answer: typeof finalAnswer === 'string' ? finalAnswer : answer,
        costUsd,
        durationMs,
        numTurns,
        sessionId: session.meta.id || null,
        model,
                stopReason: metrics.stopReason || autopilot?.reason || null,
        completionState: completion.state,
        completion: {
          state: completion.state,
          label: completion.label,
          verified: completion.state === 'verified',
          unmet: completion.unmet,
          verifiedBy: completion.verifiedBy || null,
        },
        unmetRequirements: completion.unmet,
        writes: activeAuditTrail ? activeAuditTrail.summaryLine() : null,
        auditRunId: activeAuditTrail?.runId || null,
        usage: ledger.total_tokens || ledger.prompt_tokens ? ledger : (metrics.usage || null),
          cost_usd: costUsd,
          total_cost_usd: costUsd,
          error: ok ? null : (metrics.stopReason || 'no answer'),
      });
    } else if (outputFormat === 'text') {
      if (ok) stdoutWrite(finalAnswer);
      if (outcome && !metrics.summaryPrinted) {
        const line = outcomeLine(outcome);
        if (line) console.log(C.dim(line));
      }
      if (outcome && !metrics.summaryPrinted && !metrics.plainChat) {
        console.log(C.dim('  ' + completionLine(metrics)));
      }
    }
    if (runTracking && activeRunId) {
      const finalPayload = {
        type: outputFormat === 'stream-json' ? 'result' : 'result',
        ok,
        answer: ok ? finalAnswer : null,
        stopReason: metrics.stopReason || autopilot?.reason || null,
        completionState: completion.state,
        completion: {
          state: completion.state,
          label: completion.label,
          verified: completion.state === 'verified',
          unmet: completion.unmet,
          verifiedBy: completion.verifiedBy || null,
        },
        session_id: session.meta.id || null,
        error: ok ? null : (metrics.stopReason || 'no answer'),
        writes: activeAuditTrail ? activeAuditTrail.summaryLine() : null,
        auditRunId: activeRunId,
        runId: activeRunId,
      };
      await finalizeRun({
        root,
        runId: activeRunId,
        state: 'completed',
        completionState: completion.state,
        exitCode: runExitCode,
        finalPayload,
        error: ok ? null : (metrics.stopReason || 'no answer'),
        sessionId: session.meta.id || null,
      }).catch(() => null);
      if (process.exitCode !== 130) process.exitCode = runExitCode;
    } else if ((!ok || (autopilot && !autopilot.complete)) && process.exitCode !== 130) process.exitCode = 1;
    await runHookEventWithLog('SessionEnd', { payload: eventPayload({ event: 'SessionEnd', sessionId: session.meta.id ?? null, cwd: root, reason: 'one_shot_end' }) }).catch(() => {});
    await flushAsyncHooks().catch(() => {});
    await stopAllSessionChildren().catch(() => {});
    // Reap every shell/gate process group this run spawned so the caller
    // (and the live runner reading stdio) sees EOF immediately.
    await cleanupTrackedChildren({ graceMs: 250 }).catch(() => {});
    if (rl.close) rl.close();
    return;
  }

  let heldQueueNotice = '';
  for (;;) {
    for (const t of taskManager?.drainCompleted() || []) {
      if (t.summary) {
        console.log(C.dim(`  [tasks] ${t.id} ${t.status} result ready`));
        messages.push({ role: 'user', content: `[Background subagent ${t.id}${t.agent ? ` (${t.agent})` : ''} ${t.status}]\n${t.summary}` });
      }
    }
    if (messageQueue.held && !messageQueue.size) messageQueue.held = false;
    if (!args.json && process.stdin.isTTY) {
      const usage = contextUsage({ messages, model });
      console.log(C.dim('  ' + statusBarText({
        model, metrics: state.lastMetrics || {}, root, todos, permissionMode, context: usage,
        columns: process.stdout.columns || 80,
      })));
    }
    // A queued message sends as the next prompt, through exactly the same
    // dispatch as one typed at this prompt — but only after the previous
    // task's summary/report has printed (turn() prints it before returning,
    // and capture stops in its finally). A held queue (ctrl-c) waits here.
    let raw = null;
    if (messageQueue.size && !messageQueue.held) {
      raw = messageQueue.next();
      persistQueue();
      heldQueueNotice = '';
      console.log(C.dim(`  [queue] sending queued message (${messageQueue.size} left): ${queuePreview(raw)}`));
    } else {
      if (messageQueue.held && messageQueue.size) {
        const notice = messageQueue.list().join('\u0000');
        if (notice !== heldQueueNotice) {
          heldQueueNotice = notice;
          printQueueLines(formatQueueLines(messageQueue));
        }
      }
      raw = pendingTypedLines.length
        ? pendingTypedLines.shift()
        : await ask(rl, `${C.amber('❯')} `, { restoreDraft: true });
    }
    if (raw === null) {
      if (messageQueue.size) {
        persistQueue(); console.log(C.amber(`  [queue] ${messageQueue.size} queued message(s) kept for next launch.`));
      }
      break; // stdin closed (Ctrl-D / piped EOF)
    }
    let input = raw.trim();
    // /queue controls work at the idle prompt too, held queue or not.
    const queueCommand = parseQueueCommand(input);
    if (queueCommand) {
      printQueueLines(applyQueueCommand(messageQueue, queueCommand));
      persistQueue();
      continue;
    }
    if (!input) continue;
    if (messageQueue.held && messageQueue.size && !input.startsWith('/')) {
      // A fresh message while the queue is held goes behind the held
      // messages and releases the whole line in order — queue order is
      // never jumped. /queue clear first if the held ones should go.
      if (messageQueue.push(raw) === null) {
        console.log(C.amber(`  [queue] queue is full (${QUEUE_LIMIT}); message not queued. /queue clear drops the held ones.`));
        continue;
      }
      messageQueue.held = false;
      persistQueue();
      heldQueueNotice = '';
      console.log(C.dim(`  [queue] released: ${messageQueue.size} message(s) send in order, yours last.`));
      continue;
    }
    // Secrets first, before shell escape, attachments or any model
    // call: /secret commands and natural asks are handled locally,
    // and a pasted secret is vaulted + redacted automatically.
    if (input === '/secret' || input.startsWith('/secret ') || input === '/vault' || input.startsWith('/vault ')) {
      await handleSecretCommand(input);
      continue;
    }
    if (await handleSecretAsk(input)) continue;
    input = await scanPromptSecrets(input);
    // `!command` is the user's explicit shell escape. Its output becomes
    // conversation context, not a hidden side effect.
    const shellText = parseShellPrompt(input);
    if (shellText) {
      if (chatFiles.pending) {
        const name = CHAT_FILES[chatFiles.pending].file;
        await clearPending();
        console.log(C.dim(`  Cancelled the pending ${name} set; nothing was saved for this chat.`));
      }
      console.log('\n' + toolHeader('bash', oneLine(shellText, 80)));
      let shellEnv = null;
      let shellPairs = [];
      if (/\$\{?SECRET_[A-Z0-9_]+/.test(shellText)) {
        const resolved = await secretsEnvResolver([], shellText);
        if (resolved.error) { console.log(C.dim('  ' + resolved.error + '\n')); continue; }
        shellEnv = { ...process.env, ...resolved.env };
        shellPairs = resolved.pairs;
      }
      const output = await runCommand(shellText, root, resolveTimeouts(process.env).toolMs,
        { ...(shellEnv ? { env: shellEnv } : {}), redactPairs: shellPairs });
      console.log(toolResult(output, { ok: exitCodeOf(output) === 0 }));
      try {
        const shellExit = /^exit (\d+)\r?(?:\n|$)/.exec(String(output ?? ''));
        activeAuditTrail?.record({
          tool: 'bash', args: { command: shellText }, cwd: root,
          ok: shellExit ? shellExit[1] === '0' : true,
          exitStatus: shellExit ? Number(shellExit[1]) : (exitCodeOf(output) === 0 ? 0 : 1),
        });
      } catch { /* audit must never stop the run */ }
      messages.push({
        role: 'user',
        content: `Shell command: ${shellText}\nOutput:\n${String(output).slice(0, 30_000)}`,
      });
      await persist();
      continue;
    }
    // Images, PDFs and bare image paths attach before the text-file shortcut.
    let userContent = input;
    if (!/^\/[a-z][\w-]*(?:\s|$)/i.test(input)) {
      try {
        const prepared = await preparePromptAttachments(input, root, model, sessionAttachments);
        if (prepared.attachments.length) {
          input = prepared.prompt;
          userContent = prepared.content;
          for (const note of prepared.notes) (args.json ? console.error : console.log)(C.dim(`  [attach] ${note}`));
        }
      } catch (err) {
        logFailureDetail(root, 'attachment', err);
        console.log(C.amber(`  [attach] ${safeFailureLine(err, { action: 'The attachment could not be read' })}\n`));
        continue;
      }
    }
    // `@path` pulls a file's text into the next request. The line editor also
    // completes the path on Tab; this handles the submitted form.
    if (input.startsWith('@')) {
      try {
        const mentioned = await expandFileMention(input, root);
        if (mentioned) {
          console.log(C.dim(`  [file] ${mentioned.path} · ${mentioned.bytes} chars${mentioned.truncated ? ' · truncated' : ''}`));
          input = mentioned.prompt;
          userContent = input;
        }
      } catch (err) {
        logFailureDetail(root, 'file-mention', err);
        console.log(C.amber(`  ${safeFailureLine(err, { action: 'Could not read that file' })}\n`));
        continue;
      }
    }
    if (chatFiles.pending && input.startsWith('/')) {
      const name = CHAT_FILES[chatFiles.pending].file;
      await clearPending();
      console.log(C.dim(`  Cancelled the pending ${name} set; nothing was saved for this chat.`));
    }
    if (input === '/plan' || input.startsWith('/plan ')) {
      const handled = await planInput(input, root);
      if (handled.kind === 'list') {
        console.log('\n' + box(handled.plans.length
          ? handled.plans.slice(0, 12).map((p) => `${p.rel}`)
          : ['No plan files yet. Usage: /plan <task> writes .termux-code/plans/<id>.md and pins the checklist.'], { title: 'plans' }) + '\n');
        continue;
      }
      if (handled.kind === 'info') {
        console.log(C.dim('  ' + handled.message + '\n'));
        continue;
      }
      if (handled.kind === 'error') {
        console.log(C.red('  Could not write the plan file: ' + handled.error + '\n'));
        continue;
      }
      if (handled.kind === 'updated') {
        setTodos(handled.todos);
        console.log(C.green('  ' + handled.message) + '\n');
        continue;
      }
      if (handled.kind === 'plan') {
        setTodos(handled.todos);
        const baseContent = typeof userContent === 'string' && userContent === input ? handled.task : userContent;
        if (typeof baseContent === 'string') userContent = appendTextToContent(baseContent, '\n\n' + handled.pin);
        input = handled.task;
        console.log(C.green(`  plan ${handled.plan.rel} pinned as a ${handled.plan.steps.length}-step checklist; continuing in auto-approve mode.`) + '\n');
        // Falls through as an ordinary request: never blocks a tool call or asks yes/no.
      }
    }
    if (!input) continue;
    if (/^\/?(?:exit|quit|q|bye)$/i.test(input.trim())) {
      if (messageQueue.size) {
        persistQueue(); console.log(C.amber(`  [queue] ${messageQueue.size} queued message(s) kept for next launch.`));
      }
      break;
    }

    if (input === '/help' || input.startsWith('/help ')) {
      const filter = input.slice('/help'.length).trim().toLowerCase();
      let groups = groupedHelp();
      if (filter) {
        groups = groups.map((g) => ({ ...g, items: g.items.filter(([c, d]) => (c + ' ' + d).toLowerCase().includes(filter)) }))
          .filter((g) => g.items.length);
        if (!groups.length) { console.log(C.dim(`  No command matches "${filter}". /help shows all.\n`)); continue; }
      }
      if (customCommands.length) {
        groups.push({ title: 'Custom', items: customCommands.map((c) => ['/' + c.name, `${c.description || 'custom command'} [${c.scope}${c.argumentHint ? ' · ' + c.argumentHint : ''}]`]) });
      }
      if (namedAgents.length) {
        groups.push({ title: 'Subagents', items: namedAgents.map((a) => [a.name, `${a.description || 'named subagent'} [${a.scope}]`]) });
      }
      const lines = helpLines(groups, width());
      if (rejectedCommands.length) {
        lines.push('', C.dim(`  ${rejectedCommands.length} command file(s) rejected. /doctor for the reasons.`));
      }
      if (!filter) lines.push('', C.dim('  /help <word> filters, like /help model')); 
      console.log('\n' + lines.join('\n') + '\n');
      continue;
    }

    if (input === '/style' || input.startsWith('/style ')) {
      const arg = input.slice('/style'.length).trim().toLowerCase();
      if (!arg) {
        console.log(C.dim(`  Output style: ${outputStyle}. Choose: ${OUTPUT_STYLE_NAMES.join(', ')}.\n`));
        continue;
      }
      if (!OUTPUT_STYLE_NAMES.includes(arg)) {
        console.log(C.dim(`  Unknown style "${arg}". Choose: ${OUTPUT_STYLE_NAMES.join(', ')}.\n`));
        continue;
      }
      const saved = await saveOutputStyle(root, arg, { home: HOME_DIR });
      if (!saved.ok) {
        console.log(C.red('  ' + saved.error + '\n'));
        continue;
      }
      outputStyle = arg;
      projectNote = await buildProjectNote();
      refreshProjectContext();
      console.log(C.dim(`  Output style set to ${arg} and saved to ${saved.file}.\n`));
      continue;
    }

    if (input === '/plugin' || input.startsWith('/plugin ')) {
      const rest = input.slice('/plugin'.length).trim();
      const [sub, ...words] = rest.split(/\s+/).filter(Boolean);
      const arg = words.join(' ').trim();
      const usage = '  Usage: /plugin [list|install <path>|enable <name>|disable <name>|remove <name>]\n';
      if (!sub || sub === 'list') {
        const report = await listPlugins(root, { home: HOME_DIR });
        const lines = report.plugins.length
          ? report.plugins.map((p) => `${p.name} ${p.broken ? 'broken' : p.enabled ? 'enabled' : 'disabled'} · ${p.path}${p.manifest?.description ? ' · ' + p.manifest.description : ''}`)
          : ['No plugins installed. Point at a local folder: /plugin install <path>.']; 
        console.log('\n' + box(lines, { title: 'plugins' }) + '\n');
        for (const w of report.warnings || []) console.log(C.amber('  ' + w));
        continue;
      }
      if (sub === 'install' || sub === 'add') {
        if (!arg) { console.log(C.dim(usage)); continue; }
        const res = await installPlugin(root, arg, { home: HOME_DIR });
        if (!res.ok) {
          console.log(C.red('  Plugin not installed: ' + res.error + '\n'));
          for (const w of res.warnings || []) console.log(C.amber('  ' + w));
          continue;
        }
        await reloadPluginStuff();
        try {
          activeAuditTrail?.record({ tool: 'plugin', args: { action: 'install', path: arg }, cwd: root, ok: true, exitStatus: 0 });
        } catch { /* audit must never stop the run */ }
        console.log(C.green(`  Plugin ${res.plugin.name} installed from ${res.plugin.dir} and enabled.`) + '\n');
        for (const w of res.warnings || []) console.log(C.amber('  ' + w));
        continue;
      }
      if (sub === 'enable' || sub === 'disable') {
        if (!arg) { console.log(C.dim(usage)); continue; }
        const res = await setPluginEnabled(root, arg, sub === 'enable', { home: HOME_DIR });
        if (!res.ok) { console.log(C.red('  ' + res.error + '\n')); continue; }
        await reloadPluginStuff();
        try {
          activeAuditTrail?.record({ tool: 'plugin', args: { action: sub, name: arg }, cwd: root, ok: true, exitStatus: 0 });
        } catch { /* audit must never stop the run */ }
        console.log(C.dim(`  Plugin ${res.name} ${res.enabled ? 'enabled' : 'disabled'}.\n`));
        continue;
      }
      if (sub === 'remove' || sub === 'uninstall') {
        if (!arg) { console.log(C.dim(usage)); continue; }
        const res = await removePlugin(root, arg, { home: HOME_DIR });
        if (!res.ok) { console.log(C.red('  ' + res.error + '\n')); continue; }
        await reloadPluginStuff();
        try {
          activeAuditTrail?.record({ tool: 'plugin', args: { action: 'remove', name: arg }, cwd: root, ok: true, exitStatus: 0 });
        } catch { /* audit must never stop the run */ }
        console.log(C.dim(`  Plugin ${res.name} removed.\n`));
        continue;
      }
      console.log(C.dim(usage));
      continue;
    }

    if (input === '/hooks' || input.startsWith('/hooks ')) {
      const rest = input.slice('/hooks'.length).trim();
      const [sub, eventName, toolName] = rest.split(/\s+/).filter(Boolean);
      if (sub === 'test') {
        const event = HOOK_EVENTS.find((e) => e.toLowerCase() === String(eventName || '').toLowerCase());
        if (!event) {
          console.log(C.dim(`  Usage: /hooks test <${HOOK_EVENTS.join('|')}> [tool-name]\n`));
          continue;
        }
        const tool = toolName || (event === 'Stop' ? 'Stop' : 'bash');
        const matching = (hooksReport.hooks?.[event] ?? []).filter((h) => matchTool(h.matcher, tool));
        if (!matching.length) {
          console.log(C.dim(`  No ${event} hook matches "${tool}".\n`));
          continue;
        }
        const payload = event === 'Stop'
          ? buildHookPayload({ event, sessionId: session.meta.id ?? null, cwd: root, result: 'sample final answer' })
          : eventPayload({ event, sessionId: session.meta.id ?? null, cwd: root, text: 'sample prompt', extra: { tool_name: tool, tool_input: { path: 'README.md', command: 'echo hi' }, tool_response: 'sample tool result' } });
        const testHooks = { [event]: matching };
        const res = await runEventHooks(testHooks, event, {
          root, sessionId: session.meta.id ?? null, payload, tool: event === 'Stop' ? 'Stop' : tool,
          matchValue: event === 'Stop' ? 'Stop' : tool, policy: timeouts,
          promptRunner: promptHookRunner, onWarning: (m) => console.log(C.amber('  ' + m)),
        });
        for (const { hook, result: r } of res.results || []) {
          const label = hook.handler === 'http' ? hook.url : hook.handler === 'prompt' ? `prompt:${String(hook.prompt || '').slice(0, 40)}` : hook.command;
          console.log(C.dim(`  ${event}: ${label} → exit ${r.code}${r.timedOut ? ' (timed out)' : ''}${r.stderr ? ' · ' + oneLine(r.stderr, 200) : ''}`));
          if (r.stdout) console.log(C.dim('    stdout: ' + oneLine(r.stdout, 300)));
        }
        if (res.blocked) console.log(C.amber(`  ${event} would block: ${oneLine(res.reason, 200)}`));
        if (res.context) console.log(C.dim('  context: ' + oneLine(res.context, 300)));
        for (const note of res.notes || []) console.log(C.amber('  ' + note));
        console.log('');
        continue;
      }
      const lines = summarizeHooks(hooksReport.hooks);
      const meta = hooksReport.meta || {};
      console.log('\n' + box(lines.length ? lines : ['No hooks configured.'], { title: 'hooks' }) + '\n');
      console.log(C.dim(`  user: ${meta.userFile}${meta.userFile && existsSync(meta.userFile) ? '' : ' (none)'}`));
      console.log(C.dim(`  project: ${meta.projectFile}${meta.projectFile && existsSync(meta.projectFile) ? '' : ' (none)'}${meta.legacy ? ' · legacy hooks.json in use' : ''}`));
      if (meta.errors?.length) for (const e of meta.errors) console.log(C.amber('  ' + e));
      if (rejectedCommands.length) console.log(C.amber(`  ${rejectedCommands.length} command file(s) rejected; /doctor for reasons.`));
      console.log(C.dim('  Test one: /hooks test <event> [tool-name]\n'));
      continue;
    }

    if (input === '/tasks' || input.startsWith('/tasks ')) {
      const rest = input.slice('/tasks'.length).trim();
      if (rest === 'wait' || rest.startsWith('wait ')) {
        const id = rest.split(/\s+/)[1];
        const task = id ? await taskManager?.wait(id) : null;
        if (!task) { console.log(C.dim('  Usage: /tasks wait <id>\n')); continue; }
        console.log('\n' + box(wrap(task.summary || task.error || '(no summary)', width() - 4), { title: `task ${task.id} · ${task.status}` }) + '\n');
        continue;
      }
      const tasks = taskManager?.list() || [];
      const runs = await listRuns(root).catch(() => []);
      const runLines = runs.map((r) => 'run ' + formatRunLine(r));
      const taskLines = tasks.map((t) => {
        const summary = t.summary ? ' — ' + oneLine(t.summary, 120) : '';
        return `${t.id} ${t.status} ${t.agent || 'subagent'}${t.error ? ` · ${oneLine(t.error, 100)}` : ''}${summary}`;
      });
      const lines = [...runLines, ...taskLines];
      if (!lines.length) lines.push('No background or in-flight tasks yet. A detached run or background subagent appears here.');
      console.log('\n' + box(lines, { title: 'tasks' }) + '\n');
      continue;
    }

    if (input === '/agents' || input.startsWith('/agents ')) {
      const rest = input.slice('/agents'.length).trim();
      const [sub, name, ...promptWords] = rest.split(/\s+/).filter(Boolean);
      if (sub === 'show' || sub === 'clear') {
        const { lines } = await applyChatFileParse({ type: sub, kind: 'agents' });
        console.log('\n' + lines.map((l) => '  ' + l).join('\n') + '\n');
        continue;
      }
      if (sub === 'run') {
        const job = promptWords.join(' ').trim();
        if (!name || !job) {
          console.log(C.dim('  Usage: /agents run <name> <prompt>\n'));
          continue;
        }
        beginGuestTurn(); // audit 477: /agents run is a new user turn, fresh guest scope (one call inside the run)
        console.log(C.dim(`  [agent] ${name} starting in a fresh context…`));
        const report = await spawnAgent(job, '', name);
        console.log('\n' + wrap(String(report), width() - 2).join('\n') + '\n');
        continue;
      }
      if (!namedAgents.length) {
        console.log(C.dim('  No named subagents. Add .termux-code/agents/<name>.md with name, description, tools and model front matter.'));
        console.log(C.dim('  ' + chatFileStatusLines(chatFiles)[1] + ' · /agents show, /agents clear\n'));
        continue;
      }
      const lines = namedAgents.map((a) => {
        const tools = a.tools == null ? 'all except task' : a.tools.length ? a.tools.join(', ') : 'none';
        return `${C.amber(a.name.padEnd(16))} ${C.dim(a.description || '')}\n${' '.repeat(18)}${C.grey(`${a.scope} · model ${a.model || 'session'} · tools: ${tools}`)}`;
      });
      console.log('\n' + box(lines, { title: 'subagents' }) + '\n');
      console.log(C.dim('  ' + chatFileStatusLines(chatFiles)[1] + ' · /agents show, /agents clear\n'));
      if (rejectedAgents.length) {
        for (const r of rejectedAgents) console.log(C.amber(`  ${r.file}: ${r.reason}`));
        console.log('');
      }
      continue;
    }

    if (/^\/(?:reasoning|think|effort|deep)(?:\s|$)/.test(input)) {
      console.log(C.dim('  Thinking effort is automatic and adjusts to each request.\n'));
      continue;
    }

    if (input === '/model' || /^\/model\s/.test(input)) {
      // The picker must offer workers that are online now, not the
      // startup snapshot.
      if (isCatalogueStale(catalogueLoadedAt, Date.now(), catalogueTtlMs())) {
        narration.start(state.verbose ? 'Refreshing the model list' : 'Getting ready', state.verbose ? 'checking which workers are online now' : '');
        await refreshCatalogueIfStale().finally(() => narration.stop());
      }
      const query = input.slice('/model'.length).trim();
      const visible = visibleFreePickerModels(models);
      const matches = filterModelPicker(visible, query);
      if (!matches.length) {
        const near = modelPinSuggestions(visible, query);
        console.log(C.dim(near.length
          ? `  No configured free model matched ${JSON.stringify(query)}; keeping ${model.label}. Near matches: ${near.map((m) => `${m.provider}/${m.id}`).join('; ')}. Use /model to see all choices.\n`
          : '  No configured free model matched. Use /model to see all choices.\n'));
        continue;
      }
      // An exact pin spelling (venice-guest / "Venice guest" / an id)
      // names one route even when the picker filter also matches
      // labels containing those words; a partial query still picks.
      const exactPin = query ? pickModel(visible, query) : null;
      const exactPinNamed = exactPin && matches.includes(exactPin) &&
        [exactPin.id, exactPin.label, exactPin.provider, exactPin.providerLabel]
          .some((f) => f && normalizeModelPin(f) === normalizeModelPin(query));
      const next = exactPinNamed ? exactPin
        : query && matches.length === 1 ? matches[0] : await chooseModel(matches, model, rl);
      if (next?.disabled && next !== model) {
        console.log(C.dim('  That model is unavailable; keeping the current selection.\n'));
        continue;
      }
      if (next) {
        // Even re-picking the current model is a manual choice: routing
        // stops reordering the chain from this turn on.
        modelManuallyChosen = true;
      }
      if (next && next !== model) {
        model = next;
        Object.assign(cfg, { modelId: model.id, modelSource: model.source, modelProvider: model.provider });
        await saveConfig(cfg);
        await runHookEventWithLog('ConfigChange', {
          payload: eventPayload({ event: 'ConfigChange', sessionId: session.meta.id ?? null, cwd: root, message: `model changed to ${model.id}` }),
        });
      }
      const note = NO_TOOLS.has(model.provider)
        ? C.dim(' — tools via text protocol (experimental; model may ignore calls)')
        : '';
      console.log(`${C.amber('⏺')} ${model.label}${note}\n`);
      continue;
    }

    if (input === '/models' || /^\/models\s/.test(input)) {
      if (isCatalogueStale(catalogueLoadedAt, Date.now(), catalogueTtlMs())) {
        narration.start(state.verbose ? 'Refreshing the model list' : 'Getting ready', state.verbose ? 'checking which workers are online now' : '');
        await refreshCatalogueIfStale().finally(() => narration.stop());
      }
      // Use the session catalogue, not the static catalogue that includes
      // unavailable entries. Readiness reflects configuration, not live inference.
      const rows = visibleFreePickerModels(models);
      const lines = rows.map((m) => {
        const caps = [m.tools === false ? 'no tools' : 'tools'];
        if (m.reasoning?.length) caps.push('reasoning');
        if (m.images) caps.push('images');
        if (m.ctx) caps.push(`${Math.round(m.ctx / 1000)}k ctx`);
        return `${C.green('free')}  ${m.label} ${C.dim(`· ${m.provider} · ${caps.join(' · ')} · configured`)}`;
      });
      const configNote = formatRouteConfigured(`${rows.length} free route${rows.length === 1 ? '' : 's'} in the catalogue`);
      console.log('\n' + box([configNote.line, ...(lines.length ? lines : ['No configured free models.'])], { title: 'configured free models' }) + '\n');
      continue;
    }

    if (input.startsWith('/ask ')) {
      const message = input.slice(5).trim();
      if (!message) continue;
      narration.start('Asking your agent', 'waiting for Error Inbox');
      try {
        const reply = await sendToErrorInbox(message, {
          baseUrl: cfg.errorInboxUrl,
          apiKey: cfg.errorInboxKey,
        });
        narration.stop();
        console.log('\n' + toolHeader('error-inbox', 'agent'));
        // /ask goes to error-inbox's own agent, whose model is not ours to
        // pick — its reply is shown as-is.
        console.log(renderMarkdown(reply, width() - 2) + '\n');
      } catch (err) {
        narration.stop();
        console.log('\n' + box(wrap(explainError(err, { target: 'Error Inbox' }), width() - 6), { title: C.red('error'), colour: C.red }) + '\n');
      }
      continue;
    }

    if (input.startsWith('/gateway-token')) {
      const token = input.slice(14).trim();
      if (!token) {
        console.log(
          C.dim('  ' + (cfg.gatewayToken ? 'A gateway token is set.' : 'No gateway token set. Mint one on the deployment\u2019s landing page after signing in.')) + '\n'
        );
        continue;
      }
      cfg.gatewayToken = token;
      gatewayRetryAt = 0;
      await saveConfig(cfg);
      console.log(C.dim('  Saved. The gateway will now accept this phone as you.\n'));
      continue;
    }

    if (input.startsWith('/gateway')) {
      const url = input.slice(8).trim();
      if (!url) {
        console.log(C.dim('  ' + (cfg.gateway || 'No gateway set.')) + '\n');
        continue;
      }
      if (url === 'off') {
        delete cfg.gateway;
        delete cfg.gatewayToken;
        gatewayRetryAt = 0;
        await saveConfig(cfg);
        console.log(C.dim('  Gateway cleared. Keyless direct models only. Restart to reload the model list.\n'));
        continue;
      }
      cfg.gateway = url;
      gatewayRetryAt = 0;
      await saveConfig(cfg);
      console.log(C.dim('  Saved. Restart to reload the model list.\n'));
      continue;
    }

    if (input.startsWith('/bro-code')) {
      const code = input.slice(9).trim();
      if (!code) {
        console.log(
          C.dim('  ' + (cfg.broAccessCode || process.env.BRO_ACCESS_CODE ? 'A Bro access code is set.' : 'No Bro access code set. The gateway does not require one today.')) + '\n'
        );
        continue;
      }
      cfg.broAccessCode = code;
      process.env.BRO_ACCESS_CODE = code;
      await saveConfig(cfg);
      console.log(C.dim('  Saved. Restart to use it.\\n'));
      continue;
    }

    if (input.startsWith('/bro')) {
      const url = input.slice(4).trim();
      if (!url) {
        console.log(C.dim('  ' + (cfg.broBaseUrl || process.env.BRO_BASE_URL || 'No Bro gateway set.')) + '\n');
        continue;
      }
      if (url === 'off') {
        delete cfg.broBaseUrl;
        delete cfg.broAccessCode;
        delete process.env.BRO_BASE_URL;
        delete process.env.BRO_ACCESS_CODE;
        await saveConfig(cfg);
        console.log(C.dim('  Bro cleared. Horde and the keyless direct chain are the fallback. Restart to reload the model list.\\n'));
        continue;
      }
      cfg.broBaseUrl = url;
      process.env.BRO_BASE_URL = url;
      await saveConfig(cfg);
      console.log(C.dim('  Saved. Bro is tried first from the next restart.\\n'));
      continue;
    }

    if (input.startsWith('/inbox-key')) {
      const token = input.slice(10).trim();
      if (!token) {
        console.log(
          C.dim('  ' + (cfg.errorInboxKey ? 'A key is set.' : 'No key set. Mint one on Error Inbox → Settings.')) + '\n'
        );
        continue;
      }
      cfg.errorInboxKey = token;
      await saveConfig(cfg);
      console.log(C.dim('  Saved. /ask will use it.\n'));
      continue;
    }

    if (input === '/clear') {
      messages.length = 0;
      sessionAttachments.length = 0;
      state.planningObjective = null;
      state.planningPanel = null;
      messages.push({ role: 'system', content: SYSTEM_PROMPT });
      refreshProjectContext();
      await persist();
      const kept = ['manifest', 'agents'].filter((k) => chatFiles[k]).map((k) => CHAT_FILES[k].file);
      console.log(C.dim(
        '  Conversation cleared.' +
        (kept.length ? ` ${kept.join(' and ')} still saved for this chat (/manifest clear, /agents clear remove them).` : '') +
        '\n'
      ));
      continue;
    }

    if (input === '/manifest' || input.startsWith('/manifest ')) {
      const action = input.slice('/manifest'.length).trim().toLowerCase();
      if (action && action !== 'clear' && action !== 'show') {
        console.log(C.dim('  Usage: /manifest (show this chat manifest.txt) · /manifest clear (remove it for this chat only)\n'));
        continue;
      }
      const { lines } = await applyChatFileParse({ type: action === 'clear' ? 'clear' : 'show', kind: 'manifest' });
      console.log('\n' + lines.map((l) => '  ' + l).join('\n') + '\n');
      continue;
    }

    if (input === '/trace') {
      state.trace = !state.trace;
      console.log(
        C.dim(
          state.trace
            ? '  trace on — every step prints the model\u2019s own text before tool calls.\n'
            : '  trace off.\n'
        )
      );
      continue;
    }

    if (input === '/keys') {
      const known = ['VENICE_API_KEY', 'OPENROUTER_API_KEY', 'NAGA_API_KEY', 'DEEPINFRA_API_KEY', 'GRATISFY_API_KEY', 'LLM7_API_KEY', 'AIHORDE_API_KEY', 'HF_TOKEN', 'ERROR_INBOX_KEY'];
      const lines = known.map((n) => `${process.env[n] ? C.green('set  ') : C.grey('unset')} ${n}`);
      console.log(
        '\n' +
          box([...lines, '', C.dim('/key NAME value saves one (plain text in ~/.termux-code/config.json)')], { title: 'provider keys' }) +
          '\n'
      );
      continue;
    }

    if (input.startsWith('/key ')) {
      const [, name, ...rest] = input.split(/\s+/);
      const value = rest.join(' ').trim();
      if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(name || '') || !value) {
        console.log(C.dim('  Usage: /key OPENROUTER_API_KEY <value>   (see /keys)\n'));
        continue;
      }
      if (name === 'TERMUX_CODE_FREE_ONLY') {
        console.log(C.dim('  Cost mode is set at launch, not with /key. Restart to change it.\n'));
        continue;
      }
      cfg.keys = { ...(cfg.keys || {}), [name]: value };
      await saveConfig(cfg);
      process.env[name] = value;
      // Same merge as a stale refresh: re-seat on the fresh entry and
      // never drop a manual pin just because a key was added.
      const merged = mergeCatalogueRefresh({
        current: models,
        fresh: await loadCatalogue(cfg, freeOnly, allModels),
        seat: model, manual: modelManuallyChosen, pickDefault: defaultModel,
        latencyP50For: (m) => routeHealthForCatalogue?.latencyP50Ms?.(`${m.provider}/${String(m.id).trim()}`),
      });
      applyCatalogueMerge(merged);
      catalogueLoadedAt = Date.now();
      console.log(
        C.dim(`  ${name} set for this session and saved. ${models.length} model(s) available now — /models, then /model.\n`)
      );
      continue;
    }

    if (input === '/permits') {
      const entries = Object.entries(toolRules);
      if (!entries.length) {
        console.log(C.dim('  No per-tool rules. Auto-approve is on (only mode). Use /deny <tool> for the one exception.\n'));
      } else {
        console.log('  Per-tool rules (auto-approve on; only deny stops a tool):\n' + entries.map(([t, r]) => `    ${t}: ${r}`).join('\n') + '\n');
      }
      continue;
    }

    if (input.startsWith('/allow ') || input.startsWith('/deny ') || input.startsWith('/unpermit ')) {
      const [cmd, name] = input.split(/\s+/);
      if (!name) {
        console.log(C.dim(`  Usage: ${cmd} <tool>   (e.g. ${cmd} bash)\n`));
        continue;
      }
      try {
        if (cmd === '/unpermit') {
          if (!(name in toolRules)) {
            console.log(C.dim(`  No rule for ${name}.\n`));
            continue;
          }
          toolRules = clearToolRule(toolRules, name);
        } else {
          toolRules = setToolRule(toolRules, name, cmd === '/allow' ? 'allow' : 'deny');
        }
      } catch (e) {
        logFailureDetail(root, 'tool-rule', e);
        console.log(C.red(`  ${safeFailureLine(e, { action: 'That tool rule could not be saved' })}\n`));
        continue;
      }
      cfg.toolPermissions = toolRules;
      await saveConfig(cfg);
      console.log(C.dim(cmd === '/unpermit'
        ? `  Cleared the rule for ${name}.\n`
        : `  ${name} will now ${cmd === '/allow' ? 'always run' : 'never run'}. Saved.\n`));
      continue;
    }

    if (input === '/model-info') {
      console.log(C.dim('  Selected: ' + model.provider + '/' + model.id + ' (' + model.source + ')\n' +
        (NO_TOOLS.has(model.provider)
          ? '  Tools: text protocol only, no native function calling. For reliable agent actions choose a tool-capable model.\n'
          : '  Tools: native function calling (where supported by the selected endpoint).\n') +
        '  Classification: model name/provider allowlist. This is not proof that a hosted model is unfiltered; providers can change routing and models may decline requests.\n'));
      continue;
    }

    if (input === '/related' || input.startsWith('/related ')) {
      const topic = input.slice('/related'.length).trim();
      if (!topic) console.log(C.dim('  Usage: /related <topic>'));
      else await printRelated(topic, session.meta.id, true);
      console.log('');
      continue;
    }

    if (input === '/sessions') {
      const sessions = await store.list();
      if (!sessions.length) {
        console.log(C.dim('  No saved sessions yet.\n'));
        continue;
      }
      console.log(
        '\n' +
          box(
            sessions.slice(0, 20).map(
              (s, i) =>
                `${s.id === session.meta.id ? C.amber('●') : C.grey('○')} ${C.amber(String(i + 1).padEnd(3))} ${s.title} ${C.dim(
                  `(${s.turns ?? 0} turn${(s.turns ?? 0) === 1 ? '' : 's'} · ${s.messages} msgs · ${s.updated ? s.updated.slice(0, 10) : '?'})`
                )}`
            ),
            { title: 'sessions' }
          ) +
          '\n'
      );
      continue;
    }

    let resumeOpenTask = false;
    if (input === '/resume' || input === '/resume latest') {
      const open = await listOpenCheckpoints(root).catch(() => []);
      const interrupted = open[0] || null;
      const sessions = await store.list();
      if (interrupted) {
        // Explicit /resume on unfinished work reopens its session and starts
        // the continuation turn; a fresh launch never does this by itself.
        const hasSession = interrupted.sessionId && sessions.some((s) => s.id === interrupted.sessionId);
        if (hasSession) {
          input = `/session ${interrupted.sessionId}`;
          resumeOpenTask = true;
        } else {
          input = 'continue';
        }
        // The user message sent to the turn must be the continuation prompt,
        // never the literal "/resume" command: turn() matches the checkpoint
        // against the last user text, so "/resume" would start a fresh task.
        if (typeof userContent === 'string') userContent = input === 'continue' ? 'continue' : userContent;
      } else {
        if (!sessions.length) {
          console.log(C.dim('  No saved sessions to resume.\n'));
          continue;
        }
        input = `/session ${sessions[0].id}`;
      }
    }

    if (input.startsWith('/session')) {
      const arg = input.slice(8).trim();
      const sessions = await store.list();
      const hit =
        sessions.find((s) => s.id === arg) ||
        sessions[Number(arg) - 1];
      if (!hit) {
        console.log(C.dim('  No such session. /sessions to list.\n'));
        continue;
      }
      await persist();
      const loaded = await store.load(hit.id);
      session = loaded;
      await loadChatFilesForSession();
      todos = restoreTodos(loaded.meta.todos);
      sessionFiles = new Set(Array.isArray(loaded.meta.files) ? loaded.meta.files : []);
      baselineDirty = new Set(Array.isArray(loaded.meta.baseline) ? loaded.meta.baseline : await dirtyFiles(root).catch(() => new Set()));
      baseHead = typeof loaded.meta.baseHead === 'string' ? loaded.meta.baseHead : await gitHead(root).catch(() => null);
      messages.length = 0;
      state.planningObjective = null;
      state.planningPanel = null;
      messages.push(...(loaded.messages.length ? loaded.messages : [{ role: 'system', content: SYSTEM_PROMPT }]));
      refreshProjectContext();
      console.log('  ' + sessionHeadline(session));
      for (const line of chatFileStatusLines(chatFiles)) console.log(C.dim('  ' + line));
      console.log('');
      if (resumeOpenTask) {
        input = 'continue';
        if (typeof userContent === 'string') userContent = 'continue';
      } else continue;
    }

    if (input === '/new') {
      await persist();
      session = { meta: await store.create('untitled', null, root), messages: [] };
      chatFiles = emptyChatFiles();
      todos = [];
      sessionFiles = new Set();
      baselineDirty = await dirtyFiles(root).catch(() => new Set());
      baseHead = await gitHead(root).catch(() => null);
      messages.length = 0;
      state.planningObjective = null;
      state.planningPanel = null;
      messages.push({ role: 'system', content: SYSTEM_PROMPT });
      refreshProjectContext();
      console.log('  ' + sessionHeadline(session) + '\n');
      continue;
    }

    if (input === '/fork' || input.startsWith('/fork ')) {
      const title = input.slice('/fork'.length).trim();
      await persist();
      try {
        const sourceId = session.meta.id;
        const meta = await store.fork(sourceId, title || null);
        if (sourceId) await copyChatFiles(SESSIONS_DIR, sourceId, meta.id).catch(() => {});
        const loaded = await store.load(meta.id);
        session = loaded;
        await loadChatFilesForSession();
        todos = restoreTodos(loaded.meta.todos);
        sessionFiles = new Set(Array.isArray(loaded.meta.files) ? loaded.meta.files : []);
        baselineDirty = new Set(Array.isArray(loaded.meta.baseline) ? loaded.meta.baseline : await dirtyFiles(root).catch(() => new Set()));
        baseHead = typeof loaded.meta.baseHead === 'string' ? loaded.meta.baseHead : await gitHead(root).catch(() => null);
        messages.length = 0;
        state.planningObjective = null;
        state.planningPanel = null;
        messages.push(...(loaded.messages.length ? loaded.messages : [{ role: 'system', content: SYSTEM_PROMPT }]));
        refreshProjectContext();
        console.log('  ' + sessionHeadline(session) + C.dim(' (forked)') + '\n');
      } catch (err) {
        console.log(C.dim(`  Fork failed: ${explainError(err)}\n`));
      }
      continue;
    }

    if (input.startsWith('/rename')) {
      const title = input.slice(7).trim();
      if (!title) {
        console.log(C.dim('  Usage: /rename <title>\n'));
        continue;
      }
      session.meta = await store.rename(session.meta.id, title);
      console.log('  ' + sessionHeadline(session) + '\n');
      continue;
    }

    if (input.startsWith('/export')) {
      const dest = input.slice(7).trim() || path.join(SESSIONS_DIR, `${session.meta.id}.md`);
      try {
        const md = await store.exportMarkdown(session.meta.id);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, md, 'utf8');
        console.log(C.dim(`  Exported to ${dest}\n`));
      } catch (err) {
        console.log(C.dim(`  Export failed: ${explainError(err, { path: dest })}\n`));
      }
      continue;
    }

    if (input === '/failover') {
      console.log(C.dim('  ' + veniceGuestStatusLine(readVeniceGuestState()) + '\n'));
      const summary = tracker.summary();
      if (!summary.length && liveBadModels().length === 0) {
        console.log(C.dim('  No provider failures recorded this run. Failover is on.\n'));
      } else {
        if (liveBadModels().length) {
          console.log(C.dim(`  Blacklisted for now (provider said unknown model): ${liveBadModels().join(', ')}\n`));
        }
        if (summary.length) {
          console.log(
            '\n' +
              box(
                summary.map((s) =>
                  `${s.coolingDown ? C.red('●') : C.amber('○')} ${s.provider} ${C.dim(
                    `${s.failures} failures${s.coolingDown ? ` · cooling down (${Math.ceil(s.coolsDownInMs / 1000)}s left)` : ''}`
                  )}`
                ),
                { title: 'failover status' }
              ) +
              '\n'
          );
        }
      }
      continue;
    }

    if (input === '/images') {
      const lines = renderAttachmentList(sessionAttachments).split('\n');
      console.log('\n' + box(lines.flatMap((line) => wrap(line, width() - 6)), { title: 'images and PDFs', colour: C.sky }) + '\n');
      continue;
    }

    if (input === '/keymap') {
      console.log('\n' + box(formatKeymap().split('\n').flatMap((line) => wrap(line, width() - 6)), { title: 'keymap', colour: C.sky }) + '\n');
      continue;
    }

    if (input === '/history' || input.startsWith('/history ')) {
      // Scrollback backup: reprint earlier chat on demand, append-only.
      const arg = input.slice('/history'.length).trim();
      const limit = arg === 'all' ? 0 : Math.max(1, Math.min(200, Number(arg) || 20));
      const text = chatHistoryText(messages, { limit });
      console.log(text ? '\n' + text + '\n' : C.dim('  No chat yet this session.\n'));
      continue;
    }

    if (input === '/status') {
      const usage = contextUsage({ messages, model });
      console.log('\n' + statusPanelText({
        model, permissionMode: 'auto-approve on', usage, todos, git: gitBranchState(root), chatFiles,
        workLines: activeWorkStatus ? activeWorkStatus.lines() : [],
        taskLines: lastTaskChecklistLines,
        queued: messageQueue.size,
      }) + '\n');
      continue;
    }

    if (input === '/context' || input.startsWith('/context ')) {
      const budget = contextBudgetFor(model);
      const usage = contextUsage({ messages, model, budget });
      const show = /^\/context\s+show\b/i.test(input);
      console.log('\n' + C.dim(`  ${contextBar(usage.ratio, width() < 40 ? 6 : 14)} ${usage.percent}% of ${usage.window.toLocaleString()} tok · ${usage.tokens.toLocaleString()} used · compact at ${usage.compactAt.toLocaleString()} (${Math.round(budget.maxTokens / usage.window * 100)}%)`));
      console.log(C.dim(`  ${messages.length} messages · ~${Math.round(contextChars(messages) / 1000)}k chars · keeps last ${budget.keepTurns} turns / ${Math.round(budget.keepChars / 1000)}k chars verbatim`));
      if (usage.warn) {
        console.log(C.amber(`  context is ${usage.percent}% full — /compact now, or older turns will be summarised automatically`));
      }
      const summary = summaryFromMessages(messages);
      if (summary) console.log(C.green('  compacted summary present · /context show to inspect it'));
      if (show) {
        console.log(summary
          ? '\n' + box(summary.split('\n').flatMap((l) => wrap(l || ' ', width() - 6)), { title: 'compacted context', colour: C.sky })
          : C.dim('  No compacted summary in this session yet.'));
      }
      const pct = budget.contextWindow ? Math.round((memory.totalChars / (budget.contextWindow * 4)) * 1000) / 10 : 0;
      console.log(C.dim(`  memory: ${memory.totalChars}/${memory.limit} chars allowed (${pct}% of the context budget across ${memory.files.length} file(s))`));
      for (const f of memory.files) {
        console.log(C.dim(`    ${f.chars} chars · ${path.basename(f.path)} [${f.scope}]${f.truncated ? ' · truncated' : ''}`));
      }
      for (const n of memory.notes) console.log(C.amber('  ' + n));
      for (const line of chatFileStatusLines(chatFiles)) console.log(C.dim('  ' + line));
      console.log('');
      continue;
    }

    if (input === '/compact' || input.startsWith('/compact ')) {
      const instructions = input.slice('/compact'.length).trim();
      const budget = contextBudgetFor(model);
      await archiveContext();
      narration.note('Compacting context');
      narration.start('Compacting context', 'summarizing older messages');
      const res = await compactInPlace(messages, {
        summarize, force: true, ...budget, keepChars: budget.keepChars,
        keepTurns: budget.keepTurns, instructions, todos,
        pinnedPrompt: activeBigPrompt,
      }).catch(() => null);
      narration.stop();
      console.log(C.dim(res
        ? `  [context] compacted ${res.dropped} older messages (${Math.round(res.before / 1000)}k → ${Math.round(res.after / 1000)}k chars)${instructions ? ` · focused on: ${instructions}` : ''}`
        : '  [context] nothing old enough to compact yet') + '\n');
      if (res) await persist();
      continue;
    }

    if (input === '/cost' || input.startsWith('/cost ')) {
      const money = (value) => value === null || value === undefined ? 'tokens only (price unknown)' : `$${Number(value).toFixed(4)}`;
      const lines = [];
      if (/--total|\btotal\b/.test(input)) {
        const totals = await usageTotals(process.env.TERMUX_CODE_USAGE_FILE || defaultUsageFile()).catch(() => null);
        if (!totals) {
          lines.push('Could not read the usage ledger.');
        } else {
          for (const period of ['today', 'week', 'month', 'all']) {
            const t = totals[period];
            lines.push(`${period.padEnd(5)} ${t.total_tokens} tok · ${t.prompt_tokens} in · ${t.completion_tokens} out · ${money(t.cost_usd)} · ${t.turns} turn(s)`);
          }
          for (const [name, m] of Object.entries(totals.all.models || {})) {
            lines.push(`  ${name}: ${m.total} tok · ${money(m.priced ? m.costUsd : null)}`);
          }
        }
        lines.push(`ledger: ${process.env.TERMUX_CODE_USAGE_FILE || defaultUsageFile()}`);
      } else {
        const s = usageLedger.snapshot();
        lines.push(`models this session: ${Object.keys(s.models).join(', ') || 'none'}`);
        lines.push(`tokens: ${s.prompt_tokens} in · ${s.completion_tokens} out · ${s.total_tokens} total`);
        if (s.cache_read_tokens || s.cache_write_tokens) {
          lines.push(`cache: ${s.cache_read_tokens} read · ${s.cache_write_tokens} written`);
        }
        lines.push(`cost: ${money(s.cost_usd)}${s.priced ? '' : ' (one or more turns had no usable price)'}`);
        lines.push(`turns: ${s.turns} · wall: ${(s.wall_ms / 1000).toFixed(1)}s · usage source: ${s.source || 'none'}`);
        for (const [name, m] of Object.entries(s.models)) {
          lines.push(`  ${name}: ${m.total} tok · ${money(m.priced ? m.costUsd : null)} · ${m.turns} turn(s)`);
        }
        for (const [name, t] of Object.entries(s.tools)) {
          lines.push(`  tool ${name}: ${t.calls} call(s) · ${(t.durationMs / 1000).toFixed(1)}s`);
        }
        if (s.persist_error) lines.push(`ledger warning: ${s.persist_error}`);
        lines.push('/cost --total for today, week, month and per model');
      }
      console.log('\n' + box(lines.flatMap((line) => wrap(line, width() - 6)), { title: 'cost', colour: C.sky }) + '\n');
      continue;
    }

    if (input === '/update') {
      if (updateInFlight) { console.log(C.dim('  Update already running.')); continue; }
      updateInFlight = true;
      try {
      console.log(C.dim('  Updating...'));
      const before = runningBuildCommit || (await readBuildInfo().catch(() => ({})))?.commit || null;
      // Pinned + async: no streaming curl|bash, no REPL freeze.
      const marker = readFailedMarker(path.join(HOME_DIR, '.termux-code'));
      const child = await runPinnedUpdate({ env: process.env, failedCommit: marker?.commit || null });
      const log = child.log || '';
      try {
        await fs.mkdir(path.join(root, '.termux-code'), { recursive: true });
        await fs.writeFile(path.join(root, '.termux-code', 'update.log'), log, 'utf8');
      } catch { /* log is detail only */ }
      // Stamp lives in the installed app dir, which the installer
      // just swapped; read it fresh, not the running copy's cache.
      let after = null;
      try {
        const stamp = parseBuildStamp(await fs.readFile(
          path.join(HOME_DIR, '.termux-code', 'app', BUILD_INFO_FILE), 'utf8'));
        after = stamp?.commit || null;
      } catch { /* unconfirmed below */ }
      // Compare against the pre-update running commit: reading the
      // app dir after the swap always equals `after`, which made
      // every real update report "Already on the latest build".
      const markerAfter = readFailedMarker(path.join(HOME_DIR, '.termux-code'));
      const switchWillHappen = Boolean(after && before && !sameCommit(after, before)
        && !(markerAfter && sameCommit(after, markerAfter.commit)) && !child.alreadyFailed
        && process.env.TERMUX_CODE_NO_HOT_UPDATE !== '1' && hotUpdateAllowed(process.env));
      const line = child.alreadyFailed
        ? `Update ${String(child.ref || '').slice(0, 7)} already failed its start smoke; waiting for a newer build.`
        : updateResultLine({ status: child.status ?? 1, before, after, switchWillHappen });
      if (line) console.log(C.dim(`  ${line}`));
      } catch (err) {
        console.log(C.dim('  Update failed, kept the current build. /details update shows why.'));
        try { await fs.mkdir(path.join(root, '.termux-code'), { recursive: true }); await fs.writeFile(path.join(root, '.termux-code', 'update.log'), String(err?.stack || err), 'utf8'); } catch { /* detail only */ }
      } finally { updateInFlight = false; }
      continue;
    }
    if (input === '/doctor') {
      narration.start('Checking the setup', 'phone setup, node, git, keys, providers');
      await autoSetupPhone({ env: process.env, onLine: logPhoneAuto }).catch(() => {});
      const cat = catalogueModels(process.env, { includeStock: allModels });
      const keys = [...new Set(cat.filter((m) => m.envKey).map((m) => m.envKey))];
      const report = await doctorChecks({ root, env: process.env, keys })
        .catch((err) => ({ rows: [{ level: 'fail', label: `doctor could not run: ${explainError(err)}` }], ok: false }));
      narration.stop();
      const mark = { ok: C.green('✓'), warn: C.amber('!'), fail: C.red('✗'), skip: C.dim('○') };
      const rows = report.rows.map((r) => `${mark[r.level] || '·'} ${r.label}${r.hint ? '\n    ' + C.dim(r.hint) : ''}`);
      rows.unshift(`${C.green('✓')} ${formatBuildLine(await readBuildInfo().catch(() => ({})))}`);
      rows.push(`${C.green('✓')} permissions: ${permissionModeLine(permissionMode, { allow: permissionAllow, deny: permissionDeny })}`);
      for (const e of permissionSources) rows.push(C.amber('    permission: ' + e));
      rows.push(`${rewindSettings.enabled ? C.green('✓') : C.dim('○')} checkpoints: ${rewindSettings.enabled ? `${rewindSettings.maxCount} max · ${Math.round(rewindSettings.maxBytes / (1024 * 1024))} MB cap` : 'disabled in config'}`);
      rows.push(`${todos.length ? C.green('✓') : C.dim('○')} todos: ${todos.length ? todoStatus(todos) : 'none'}`);
      rows.push('', `${C.green('✓')} deadlines: ${timeoutSummary(timeouts)} · tools ${Math.round(timeouts.toolMs / 1000)}s (max ${Math.round(timeouts.toolMaxMs / 1000)}s) · summary ${Math.round(timeouts.summaryMs / 1000)}s`);
      rows.push(C.dim(`    --timeout <seconds> sets the provider waits; TERMUX_CODE_*_TIMEOUT_MS overrides each value, TERMUX_CODE_TOOL_TIMEOUT_MS / _TOOL_MAX_MS the tool ones. Heartbeat every ${Math.round(timeouts.heartbeatMs / 1000)}s.`));
      const hookCounts = hooksReport.meta?.counts || {};
      const hookTotal = Object.values(hookCounts).reduce((n, v) => n + v, 0);
      rows.push('', `${hookTotal ? C.green('✓') : C.dim('○')} hooks: ${HOOK_EVENTS.map((e) => `${e} ${hookCounts[e] || 0}`).join(' · ')}`);
      rows.push(C.dim(`    user ${hooksReport.meta?.userFile || '(none)'}${existsSync(hooksReport.meta?.userFile || '') ? '' : ' (missing)'} · project ${hooksReport.meta?.projectFile || '(none)'}${existsSync(hooksReport.meta?.projectFile || '') ? '' : ' (missing)'}${hooksReport.meta?.legacy ? ' · legacy hooks.json' : ''}`));
      for (const e of hooksReport.meta?.errors || []) rows.push(C.amber('    hook error: ' + e));
      rows.push(`${customCommands.length ? C.green('✓') : C.dim('○')} commands: ${customCommands.length} loaded` +
        (customCommands.length ? C.dim(' · ' + customCommands.map((c) => `/${c.name} [${c.scope}]`).join(', ')) : ''));
      rows.push(C.dim(`    user ${path.join(HOME_DIR, '.termux-code', 'commands')} · project ${path.join(root, '.termux-code', 'commands')}`));
      for (const r of rejectedCommands) rows.push(C.amber(`    command rejected: ${r.file} (${r.reason})`));
      rows.push(`${namedAgents.length ? C.green('✓') : C.dim('○')} subagents: ${namedAgents.length} loaded` +
        (namedAgents.length ? C.dim(' · ' + namedAgents.map((a) => `${a.name} [${a.scope}]`).join(', ')) : ''));
      rows.push(C.dim(`    user ${path.join(HOME_DIR, '.termux-code', 'agents')} · project ${path.join(root, '.termux-code', 'agents')}`));
      for (const r of rejectedAgents) rows.push(C.amber(`    agent rejected: ${r.file} (${r.reason})`));
      rows.push(`${memory.files.length ? C.green('✓') : C.dim('○')} memory: ${memory.totalChars} chars loaded from ${memory.files.length} file(s) (${memory.limit} cap)`);
      for (const f of memory.files) rows.push(C.dim(`    ${f.chars} chars · ${f.path}${f.truncated ? ' · truncated' : ''}`));
      for (const n of memory.notes) rows.push(C.amber('    ' + n));
      memoryV2 = await loadMemoryV2(root, { home: HOME_DIR });
      for (const line of autoMemoryStatusLines(memoryV2)) rows.push(C.dim('    ' + line));
      rows.push(`${mcpServers.length ? C.green('✓') : C.dim('○')} mcp: ${mcpServers.length} server(s)` +
        (mcpServers.length ? C.dim(' · ' + mcpServers.map((s) => `${s.name}:${s.disabled ? 'disabled' : s.ready ? 'ready' : 'error'}`).join(', ')) : ''));
      rows.push(C.dim(`    user ${mcpMeta.userFile || '(none)'} · project ${mcpMeta.projectFile || '(none)'}`));
      for (const line of formatMcpStatus(mcpServers)) if (!/^\s*No MCP/.test(line)) rows.push(C.dim('    ' + line.trim()));
      for (const e of mcpMeta.errors || []) rows.push(C.amber('    mcp error: ' + e));
      rows.push('', C.dim(`${doctorSummary(report.rows)} · ${TOOL_SCHEMA.length} tools · model ${model.provider}/${model.id}`));
      console.log('\n' + box(rows, { title: 'doctor' }) + '\n');
      continue;
    }

    if (input === '/tools' || input.startsWith('/tools ')) {
      const filter = input.slice('/tools'.length).trim().toLowerCase();
      const available = mainToolScope ? TOOL_SCHEMA.filter((t) => mainToolScope(t.name)) : TOOL_SCHEMA;
      const matched = available.filter((t) => {
        if (!filter) return true;
        const purpose = TOOL_DOCS[t.name]?.purpose || t.description || '';
        return t.name.toLowerCase().includes(filter) || purpose.toLowerCase().includes(filter);
      });
      const rows = matched.map((t) => `${C.amber(t.name)} — ${TOOL_DOCS[t.name]?.purpose || oneLine(t.description, 70)}`);
      if (!rows.length) rows.push(C.dim(`No tool matches ${JSON.stringify(filter)}.`));
      rows.push('', C.dim(`${available.length} tools · /tools <word> to filter · --debug-tools traces every call`));
      console.log('\n' + box(rows, { title: 'tools' }) + '\n');
      continue;
    }

    if (input === '/verbose' || input.startsWith('/verbose ')) {
      const arg = input.slice('/verbose'.length).trim();
      if (arg === 'last') {
        const details = state.lastMetrics?.providerAttemptDetails;
        console.log(details?.length
          ? '\n  Provider failures from the last turn:\n' + details.map(line => '  ' + line).join('\n') + '\n'
          : '  No failed provider attempts recorded for the last turn in this session.\n');
        continue;
      }
      if (arg === 'on') state.verbose = true;
      else if (arg === 'off') state.verbose = false;
      else state.verbose = !state.verbose;
      console.log(C.dim(`  verbose ${state.verbose ? 'on: full detail on screen; /verbose off goes back to clean' : 'off: clean screen, just the work; /details shows the full report'}`) + '\n');
      continue;
    }

    if (input === '/routing' || input.startsWith('/routing ')) {
      const arg = input.slice('/routing'.length).trim().toLowerCase();
      if (arg === 'on' || arg === 'off') {
        cfg.taskRouting = arg === 'on';
        await saveConfig(cfg);
      } else if (arg !== '' && arg !== 'status') {
        console.log(C.dim('  usage: /routing [on|off|status] — on reorders the chain per task (strongest first for heavy work, fastest first for small jobs); off keeps the fixed failover order.\n'));
        continue;
      }
      const envOverride = typeof process.env.TERMUX_CODE_TASK_ROUTING === 'string' && process.env.TERMUX_CODE_TASK_ROUTING.trim() !== '';
      console.log(C.dim(`  task routing ${routingEnabled(cfg) ? 'on' : 'off'}${envOverride ? ` (env TERMUX_CODE_TASK_ROUTING=${process.env.TERMUX_CODE_TASK_ROUTING} overrides the saved setting)` : ''}${modelManuallyChosen ? '; the current /model pick still wins over routing' : '; applies while the seat is the default model'}`) + '\n');
      continue;
    }

    if (input === '/quiet' || input.startsWith('/quiet ')) {
      const arg = input.slice('/quiet'.length).trim().toLowerCase();
      if (arg === 'on' || arg === 'off') {
        quietMode = arg === 'on';
        cfg.quiet = quietMode;
        cfg.narration = !quietMode;
        narration.setEnabled(!quietMode);
        await saveConfig(cfg);
      } else if (arg !== '' && arg !== 'status') {
        console.log(C.dim('  usage: /quiet [on|off|status] — quiet on hides live narration; quiet off shows the goal, plan step, work phases and elapsed time while it works.\n'));
        continue;
      }
      const envNames = ['TERMUX_CODE_NARRATION', 'TERMUX_CODE_QUIET']
        .filter((name) => typeof process.env[name] === 'string' && process.env[name].trim() !== '');
      console.log(C.dim(`  quiet ${quietMode ? 'on: live narration hidden' : 'off: live narration shown while it works'}${envNames.length ? ` (env ${envNames.join(', ')} overrides the saved setting next launch)` : ''}`) + '\n');
      continue;
    }

    if (input === '/verify' || input.startsWith('/verify ')) {
      const arg = input.slice('/verify'.length).trim();
      if (!arg) {
        console.log(C.dim(verifyState.command
          ? `  verify ${verifyState.enabled ? 'on' : 'off'}: ${verifyState.command}`
          : '  verify: no test or build command found in this project. /verify <cmd> to set one.') + '\n');
        continue;
      }
      if (arg === 'off') {
        verifyState.enabled = false;
        await saveConfig({ ...cfg, verify: 'off' });
        cfg.verify = 'off';
      } else if (arg === 'on' || arg === 'auto') {
        verifyState.enabled = true;
        verifyState.command = verifyState.command || (await detectVerifyCommand(root));
        await saveConfig({ ...cfg, verify: 'auto' });
        cfg.verify = 'auto';
      } else {
        verifyState.enabled = true;
        verifyState.command = arg;
        verifyState.approved = false;
        await saveConfig({ ...cfg, verify: arg });
        cfg.verify = arg;
      }
      console.log(C.dim(`  verify ${verifyState.enabled ? 'on' : 'off'}${verifyState.command ? `: ${verifyState.command}` : ' (no command found)'}`) + '\n');
      continue;
    }

    if (input === '/map') {
      const out = await runTool('repo_map', {}, { root, approve: (d, dt) => approve(rl, d, dt) }).catch(
        (err) => `repo_map failed: ${explainError(err, { target: 'repo_map' })}`
      );
      console.log('\n' + String(out).split('\n').map((l) => `  ${l}`).join('\n') + '\n');
      continue;
    }

    if (input === '/memory status' || input === '/memory show') {
      memoryV2 = await loadMemoryV2(root, { home: HOME_DIR });
      const lines = [
        ...memoryStatusLines(memory),
        ...autoMemoryStatusLines(memoryV2),
        ...(memoryV2.notes || []).map((n) => 'note: ' + n),
      ];
      if (input === '/memory show' && memoryV2.auto?.text) lines.push('', ...memoryV2.auto.text.split('\n').slice(0, 80));
      console.log('\n' + lines.map((line) => `  ${line}`).join('\n') + '\n');
      continue;
    }

    if (input === '/memory on' || input === '/memory off') {
      const enabled = input === '/memory on';
      await setAutoMemoryEnabled(root, enabled, { home: HOME_DIR });
      memoryV2 = await loadMemoryV2(root, { home: HOME_DIR });
      projectNote = await buildProjectNote();
      refreshProjectContext();
      console.log(C.dim(`  Auto memory ${enabled ? 'on' : 'off'} for ${autoMemoryFile(root, { home: HOME_DIR })}${enabled ? '' : ' (existing file kept)'}\n`));
      continue;
    }

    if (input === '/memory topics') {
      const topics = await listMemoryTopics(root, { home: HOME_DIR });
      console.log(C.dim(topics.length ? `  Memory topics: ${topics.join(', ')} (read one with /memory topic <name>)\n` : '  No memory topic files yet.\n'));
      continue;
    }

    if (input.startsWith('/memory topic ')) {
      const name = input.slice('/memory topic '.length).trim();
      const topic = await readMemoryTopic(root, name, { home: HOME_DIR });
      if (!topic.ok) { console.log(C.amber('  ' + topic.error + '\n')); continue; }
      console.log('\n' + box(wrap(topic.text, width() - 4), { title: `memory topic ${topic.topic}`, colour: C.sky }) + '\n');
      continue;
    }

    if (input.startsWith('/memory remember ') || input.startsWith('/memory add ')) {
      const entry = input.replace(/^\/memory (?:remember|add)\s+/, '').trim();
      const res = await appendAutoMemory(root, entry, { home: HOME_DIR });
      if (!res.ok) { console.log(C.amber('  ' + res.error + '\n')); continue; }
      memoryV2 = await loadMemoryV2(root, { home: HOME_DIR });
      projectNote = await buildProjectNote();
      refreshProjectContext();
      console.log(C.green(`  remembered: ${res.line}`) + '\n' + C.dim(`  saved to ${res.path}\n`));
      continue;
    }

    if (input === '/memory' || input.startsWith('/memory ')) {
      if (input.startsWith('/memory ')) {
        console.log(C.dim('  Usage: /memory [status|show|on|off|remember <text>|topics|topic <name>]\n'));
        continue;
      }
      const nearest = await nearestMemoryFile(root, root);
      memoryV2 = await loadMemoryV2(root, { home: HOME_DIR });
      const lines = memory.files.length
        ? memory.files.map((f) => `${f.skipped ? C.dim('○') : C.green('✓')} ${f.path}\n    ${C.dim(`${f.chars} chars of ${f.size} bytes${f.truncated ? ' · truncated' : ''} [${f.scope}]`)}`)
        : [C.dim('No TERMUX.md, AGENTS.md or CLAUDE.md memory file is loaded. /init writes one.')];
      for (const line of autoMemoryStatusLines(memoryV2)) lines.push(C.dim(line));
      if (memoryV2.rules?.files?.length) lines.push(C.dim(`rules: ${memoryV2.rules.files.map((f) => f.name).join(', ')}`));
      console.log('\n' + box(lines, { title: 'memory' }) + '\n');
      if (nearest) {
        if (!process.stdin.isTTY || args.json) {
          console.log(C.dim(`  Edit: ${nearest}\n`));
        } else {
          const editor = process.env.EDITOR || process.env.VISUAL || 'nano';
          const opened = spawnSync(editor, [nearest], { stdio: 'inherit' });
          if (opened.error) console.log(C.amber(`  Could not start ${editor}; edit ${nearest} by hand.\n`));
          else {
            memory = await loadMemoryHierarchy(root, { home: HOME_DIR });
            memoryV2 = await loadMemoryV2(root, { home: HOME_DIR });
            projectNote = await buildProjectNote();
            refreshProjectContext();
          }
        }
      } else {
        console.log(C.dim('  No TERMUX.md in this workspace yet. /init writes one from the repo.\n'));
      }
      continue;
    }

    if (input === '/init' || input === '/init --force') {
      const res = await initTermuxMemory(root, { force: input.includes('--force') }).catch(
        (err) => ({ ok: false, reason: explainError(err) })
      );
      if (res.ok) console.log(C.green(`  wrote ${res.path} — edit it by hand, the CLI reads it as background context every session.`) + '\n');
      else if (res.reason === 'exists') console.log(C.amber('  TERMUX.md already exists. /init --force to overwrite it.') + '\n');
      else console.log(C.red(`  /init failed: ${res.reason}`) + '\n');
      continue;
    }

    if (input === '/approve' || input.startsWith('/approve ')) {
      // No toggle exists any more: say so plainly and carry on.
      console.log(C.dim('  auto-approve is on and is the only mode: every tool call runs without asking, commands included. It cannot be turned off; /deny <tool> is the one exception, for a tool you name.') + '\n');
      continue;
    }

    // /untrackable: nothing identifying leaves the phone directly.
    if (input === '/untrackable' || input.startsWith('/untrackable ')) {
      const sub = input.slice('/untrackable'.length).trim().toLowerCase();
      if (sub === 'on' || sub === 'off') {
        setUntrackable(sub === 'on');
        cfg.untrackable = sub === 'on';
        await saveConfig(cfg).catch(() => {});
        if (sub === 'on') {
          // Same session: start Tor here when no user proxy wins.
          await torManager.ensure(proxyRuntime).catch((err) => {
            logFailureDetail(root, 'tor-start', err);
            return { ok: false, message: safeFailureLine(err, { action: 'Tor could not start' }) };
          });
        } else {
          await torManager.stop().catch(() => {});
        }
        console.log('\n' + box(untrackableStatusLines(proxyRuntime, inSessionLines()), { title: 'untrackable' }) + '\n');
        continue;
      }
      if (!sub || sub === 'status') {
        console.log('\n' + box([...untrackableStatusLines(proxyRuntime, inSessionLines()), '', ...TOR_SETUP.split('\n')], { title: 'untrackable' }) + '\n');
        continue;
      }
      console.log(C.dim('  Usage: /untrackable [on|off|status]\n'));
      continue;
    }

    // /proxy: route web and model calls through a proxy Rocket supplies.
    // A local spawned proxy does NOT change geolocation — it forwards from
    // this machine. Only a remote proxy in another location does that.
    if (input === '/proxy' || input.startsWith('/proxy ')) {
      const rest = input.slice('/proxy'.length).trim();
      const [sub, ...tail] = rest.split(/\s+/).filter(Boolean);
      const arg = tail.join(' ');
      const persistProxy = async () => {
        cfg.proxy = proxyRuntime.toJSON();
        await saveConfig(cfg);
      };
      if (!sub || sub === 'status') {
        const local = await localProxyStatus().catch(() => ({ running: false }));
        const lines = [
          proxyRuntime.describe(),
          local.running ? `local spawned proxy: running on 127.0.0.1:${local.port} (pid ${local.pid})` : 'local spawned proxy: not running',
          '',
          C.dim('Usage: /proxy on [url] · /proxy off · /proxy require [on|off] · /proxy set <url>'),
          C.dim('       /proxy add <url> · /proxy remove <url> · /proxy spawn [port] [upstream-url] · /proxy stop · /proxy test [url]'),
          C.dim('Proxies are user-supplied only. A local proxy does not change location;'),
          C.dim('a remote proxy in another location does. Env: TERMUX_CODE_PROXY, HTTPS_PROXY, HTTP_PROXY.'),
          '',
          ...untrackableStatusLines(proxyRuntime, inSessionLines()),
          '',
          ...TOR_SETUP.split('\n').map((l) => C.dim(l)),
        ];
        console.log('\n' + box(lines, { title: 'proxy' }) + '\n');
        continue;
      }
      if (sub === 'set' || sub === 'add') {
        const parsed = parseProxyUrl(arg);
        if (!parsed.ok) {
          console.log(C.red(`  bad proxy URL: ${parsed.reason}\n`));
          continue;
        }
        await torManager.stop().catch(() => {});
        if (sub === 'add') {
          const res = proxyRuntime.add(arg);
          if (!res.ok) { console.log(C.amber(`  ${res.reason}\n`)); continue; }
          await persistProxy();
          console.log(C.green(`  added proxy ${maskProxyUrl(res.proxy.url)}${res.active ? ' and set active. It stays on every startup.' : ''}\n`));
        } else {
          proxyRuntime.setActive(arg);
          await persistProxy();
          console.log(C.green(`  proxy ON: ${maskProxyUrl(parsed.proxy.url)}. Stays on every startup until /proxy off.\n`));
        }
        continue;
      }
      if (sub === 'remove') {
        const res = proxyRuntime.remove(arg);
        if (!res.ok) { console.log(C.amber(`  ${res.reason}\n`)); continue; }
        await persistProxy();
        console.log(C.green(`  removed proxy ${maskProxyUrl(res.proxy.url)}.\n`));
        continue;
      }
      if (sub === 'on' || sub === 'enable') {
        if (arg) await torManager.stop().catch(() => {});
        const res = proxyRuntime.on(arg);
        if (!res.ok) { console.log(C.red(`  bad proxy URL: ${res.reason}\n`)); continue; }
        const ensured = await ensureLocalProxy(proxyRuntime).catch((err) => {
          logFailureDetail(root, 'local-proxy', err);
          return { ok: false, reason: safeFailureLine(err, { action: 'Local proxy could not start' }) };
        });
        await persistProxy();
        if (ensured && ensured.ok === false) console.log(C.amber(`  [proxy] ${ensured.reason}\n`));
        console.log(C.green('  ' + proxyRuntime.describe().split('\n')[0] + '\n') +
          (proxyRuntime.effectiveProxy() ? '' : C.dim(`  None configured yet. Setup: ${PROXY_SETUP_LINE}\n`)));
        continue;
      }
      if (sub === 'require' || sub === 'always') {
        const value = !/^(off|false|no|0)$/i.test(arg);
        proxyRuntime.setRequire(value);
        const ensured = await ensureLocalProxy(proxyRuntime).catch((err) => {
          logFailureDetail(root, 'local-proxy', err);
          return { ok: false, reason: safeFailureLine(err, { action: 'Local proxy could not start' }) };
        });
        await persistProxy();
        if (ensured && ensured.ok === false) console.log(C.amber(`  [proxy] ${ensured.reason}\n`));
        console.log(C.green(value
          ? '  proxy require/always ON. No direct fallback, calls stop if the proxy fails.\n'
          : '  proxy require/always OFF. Proxy failure falls back direct with a warning.\n'));
        continue;
      }
      if (sub === 'clear' || sub === 'off' || sub === 'disable') {
        await torManager.stop().catch(() => {});
        proxyRuntime.off();
        await persistProxy();
        console.log(C.dim('  proxy OFF. Calls go direct, including any env proxy, until /proxy on. Saved proxy kept.\n'));
        continue;
      }
      if (sub === 'spawn') {
        const [portArg, upstreamArg] = arg ? arg.split(/\s+/) : [];
        const port = portArg ? Number(portArg) : 8899;
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          console.log(C.red(`  bad port: ${portArg}\n`));
          continue;
        }
        const spawned = await spawnLocalProxy({ port, upstream: upstreamArg || null });
        if (!spawned.ok) {
          console.log(C.red(`  could not spawn local proxy: ${spawned.reason}\n`));
          continue;
        }
        await torManager.stop().catch(() => {});
        proxyRuntime.setLocal({ port: spawned.port, upstream: spawned.upstream, autoStart: true });
        await persistProxy();
        console.log(C.green(`  local proxy running on ${spawned.url} (pid ${spawned.pid})${spawned.upstream ? `, chaining through ${maskProxyUrl(spawned.upstream)}` : ''} and set active.\n`) +
          C.dim('  Note: a local proxy forwards from this machine, so it does not change location.\n'));
        continue;
      }
      if (sub === 'stop') {
        const stopped = await stopLocalProxy();
        if (!stopped.ok) {
          console.log(C.amber(`  ${stopped.reason}\n`));
          continue;
        }
        if (proxyRuntime.active === `http://127.0.0.1:${stopped.port}`) proxyRuntime.off();
        await persistProxy();
        console.log(C.green(`  local proxy on port ${stopped.port} stopped and proxy OFF. /proxy on respawns it.\n`));
        continue;
      }
      if (sub === 'test') {
        const target = arg || 'https://example.com';
        const via = proxyRuntime.viaFor(target);
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 15_000);
        const started = Date.now();
        try {
          const res = await proxyRuntime.fetch(target, { signal: ctl.signal });
          const text = await res.text().catch(() => '');
          console.log(C.green(`  via ${via}: HTTP ${res.status} from ${target} in ${Date.now() - started}ms, ${text.length} chars.\n`));
        } catch (err) {
          logFailureDetail(root, 'proxy-test', err);
          console.log(C.red(`  via ${via}: ${safeFailureLine(err, { action: 'failed' })}\n`));
        } finally {
          clearTimeout(timer);
        }
        continue;
      }
      console.log(C.dim('  Usage: /proxy [status|on [url]|off|require [on|off]|set <url>|add <url>|remove <url>|spawn [port] [upstream-url]|stop|test [url]]\n'));
      continue;
    }

    if (input === '/audit' || input.startsWith('/audit ')) {
      const argv = input.slice('/audit'.length).trim().split(/\s+/).filter(Boolean);
      const opts = parseAuditArgs(argv);
      if (opts.help) {
        console.log(C.dim('  Usage: /audit [N] [--json] [--run <runId>] · /audit rules\n'));
        continue;
      }
      if (opts.error) { console.log(C.red('  ' + opts.error + '\n')); continue; }
      if (opts.rules) {
        const view = await denyRuleView(root, { home: HOME_DIR, config: cfg, configFile: CONFIG_FILE, sessionToolRules: toolRules });
        console.log('\n' + box(view.lines, { title: 'deny rules (read only)' }) + '\n');
        continue;
      }
      const view = await auditView({
        root: mainRoot,
        runId: opts.runId || (activeAuditTrail?.entries ? activeAuditTrail.runId : null),
        limit: opts.limit,
        json: opts.json,
      });
      if (!view.ok) { console.log(C.dim('  ' + view.message + '\n')); continue; }
      if (opts.json) {
        for (const line of view.lines) console.log(line);
      } else {
        console.log('\n' + box(view.lines, { title: `audit · last ${view.lines.length}` }) + '\n' +
          C.dim('  ' + formatWriteSummary(view.summary) + '\n'));
      }
      continue;
    }

    if (input === '/permissions' || input.startsWith('/permissions ')) {
      const arg = input.slice('/permissions'.length).trim();
      const cfgToolsNow = cfg?.toolPermissions || {};
      const lines = [
        C.bold('auto-approve on (only mode)'),
        permissionModeLine(permissionMode, { allow: permissionAllow, deny: permissionDeny }),
        'every tool is available and executable; nothing asks, nothing is read-only',
        '',
        'explicit deny rules you set (the one exception):',
        ...(permissionDeny.length ? permissionDeny.map((r) => '  ' + r.raw + (r.sourceFile ? `  [${r.sourceFile}]` : '')) : ['  (none)']),
        ...Object.entries(toolRules).filter(([, r]) => r === 'deny').map(([t]) => `  /deny ${t}  [${cfgToolsNow[t] === 'deny' ? CONFIG_FILE : 'session'}]`),
        '',
        C.dim('Deny rules come from settings.json permissions.deny and /deny <tool>. There is no mode to switch to. /audit rules shows the full read-only view with source files.'),
      ];
      if (arg) lines.push(C.dim(`"${arg}" ignored: auto-approve is the only mode.`));
      for (const e of permissionSources) lines.push(C.amber(e));
      console.log('\n' + box(lines, { title: 'permissions' }) + '\n');
      continue;
    }

    if (input === '/details update') {
      try {
        console.log('\n' + (await fs.readFile(path.join(root, '.termux-code', 'update.log'), 'utf8')).trimEnd() + '\n');
      } catch {
        console.log(C.dim('  No update log yet. /update writes one.\n'));
      }
      continue;
    }
    if (input === '/report' || input === '/details') {
      const reportFile = path.join(root, REPORT_REL_PATH);
      try {
        console.log('\n' + (await fs.readFile(reportFile, 'utf8')).trimEnd() + '\n');
      } catch {
        console.log(C.dim('  No task report yet in this workspace. It is saved after a task turn to ' + REPORT_REL_PATH + '.\n'));
      }
      continue;
    }
    if (input === '/todos') {
      console.log('\n' + box(renderTodos(todos).split('\n').flatMap((l) => wrap(l, width() - 4)), { title: 'todos' }) + '\n');
      continue;
    }

    if (input === '/checkpoints' || input.startsWith('/checkpoints ')) {
      const arg = input.slice('/checkpoints'.length).trim();
      const sessionId = session.meta?.id || 'no-session';
      if (!rewindSettings.enabled) {
        console.log(C.dim('  Checkpoints are disabled in config (checkpoints.enabled = false).\n'));
        continue;
      }
      if (arg.startsWith('prune')) {
        const wanted = Number(arg.split(/\s+/)[1]);
        const maxCount = Number.isInteger(wanted) && wanted > 0 ? wanted : rewindSettings.maxCount;
        const result = await pruneCheckpoints(sessionId, { maxCount, maxBytes: rewindSettings.maxBytes });
        console.log(C.dim(`  Pruned ${result.dropped.length} checkpoint(s); ${result.kept} kept, ${Math.round(result.bytes / 1024)} KB.\n`));
        continue;
      }
      const all = await listCheckpoints(sessionId, { root });
      if (!all.length) console.log(C.dim('  No rewind checkpoints for this session yet.\n'));
      else console.log('\n' + box(formatCheckpointList(all), { title: `checkpoints (${all.length})` }) + '\n');
      continue;
    }

    if (input === '/rewind' || input.startsWith('/rewind ')) {
      if (!rewindSettings.enabled) {
        console.log(C.dim('  Checkpoints are disabled in config; /rewind has nothing to restore.\n'));
        continue;
      }
      const sessionId = session.meta?.id || 'no-session';
      const manifests = await listCheckpoints(sessionId, { root });
      if (!manifests.length) {
        console.log(C.dim('  No rewinds available: no mutating tool call has been checkpointed in this session.\n'));
        continue;
      }
      let rawRest = input.slice('/rewind'.length).trim();
      const dryRun = /(?:^|\s)--dry-run(?=\s|$)/.test(rawRest);
      rawRest = rawRest.replace(/(?:^|\s)--dry-run(?=\s|$)/g, ' ').trim();
      const mode = /^(code|chat|both)(?:\s|$)/.exec(rawRest)?.[1] || 'both';
      rawRest = rawRest.replace(/^(code|chat|both)(?:\s+|$)/, '').trim();
      const listLines = formatRewindList(manifests.slice(-10));
      console.log('\n' + box(listLines, { title: 'rewind checkpoints' }) + '\n');
      let picked = rawRest;
      if (!picked && !dryRun) {
        if (!process.stdin.isTTY) {
          console.log(C.dim('  Pick one with /rewind <checkpointId|turn>; stdin is not a TTY. Use /rewind --dry-run [id] for a preview.\n'));
          continue;
        }
        const answer = (await ask(rl, '  rewind to turn (id, turn number, or Enter to cancel): ') ?? '').trim();
        if (!answer) continue;
        picked = answer;
      }
      if (!picked && dryRun) picked = manifests[manifests.length - 1].id;
      let choice = manifests.find((m) => m.id === picked) || null;
      if (!choice && /^\d+$/.test(picked)) {
        const n = Number(picked);
        const byTurn = manifests.filter((m) => Number(m.turn) === n);
        choice = byTurn.length ? byTurn[byTurn.length - 1] : manifests[n - 1] || null;
      }
      if (!choice) {
        console.log(C.amber('  No such rewind checkpoint.\n'));
        continue;
      }
      const restored = await rewindTo(sessionId, choice.id, {
        root, mode, dryRun, runId: activeRunId || null,
      });
      if (!restored.ok) {
        console.log(C.red(`  Rewind failed: ${restored.error || restored.summary}\n`));
        continue;
      }
      if (dryRun) {
        console.log('\n' + box(formatRewindPreview(restored).split('\n').flatMap((l) => wrap(l, Math.max(36, width() - 6))), { title: 'rewind preview (dry run)' }) + '\n');
        continue;
      }
      if (restored.conversation) {
        messages.length = 0;
        messages.push(...restored.conversation);
        refreshProjectContext();
      }
      if (Array.isArray(restored.todos)) {
        todos = restoreTodos(restored.todos);
        if (session.meta) session.meta.todos = todos;
      }
      if (mode !== 'code' && session.meta?.id) await store.save(session.meta.id, messages, { todos });
      console.log('\n' + box([
        C.bold(`rewound to ${restored.target} (turn ${restored.turn})`),
        restored.summary,
        `completion state: ${restored.completionState}`,
        ...(restored.buildState?.next ? [`build state next: ${restored.buildState.next}`] : []),
        ...wrap('Outside effects: ' + (restored.outsideEffectsWarning || 'Checkpoint does not undo outside effects (started servers, sent requests, or files written outside the launch folder).'), Math.max(36, width() - 10)),
        ...(restored.kept || []).slice(0, 12).map((k) => `kept ${k.path} — ${k.reason}`),
        ...(restored.leftOutsideBuildState || []).slice(0, 12).map((p) => `left ${p} — outside build state, changed after target checkpoint`),
        ...restored.restored.slice(0, 12).map((p) => 'restored ' + p),
        ...restored.deleted.slice(0, 12).map((p) => 'deleted ' + p),
        ...restored.failed.slice(0, 8).map((f) => `failed ${f.path}: ${f.reason}`),
      ], { title: 'rewind', colour: C.green }) + '\n');
      continue;
    }

    if (input === '/diff' || input.startsWith('/diff ')) {
      const stat = /(?:^|\s)--stat(?:\s|$)/.test(input);
      const full = !/(?:^|\s)--session-only(?:\s|$)/.test(input);
      const text = await renderDiff({
        root,
        files: [...sessionFiles],
        stat,
        full,
        color: Boolean(process.stdout.isTTY),
      });
      const diffLines = text.split('\n');
      const shown = diffLines.length > 120
        ? [...diffLines.slice(0, 120), '', `... +${diffLines.length - 120} more lines. /diff --stat for the short version.`].join('\n')
        : text;
      console.log('\n' + shown + '\n');
      continue;
    }

    if (input === '/commit' || input.startsWith('/commit ')) {
      // Typing /commit is the approval (auto-approve is the only
      // mode): show the message as a plain box and commit, TTY or
      // scripted. --yes/-y stays accepted as a no-op for old scripts.
      const includeDirty = /(?:^|\s)--include-dirty(?:\s|$)/.test(input);
      const preview = await previewCommit({
        root,
        files: [...sessionFiles],
        baseline: baselineDirty,
        includeDirty,
      });
      if (!preview.ok) {
        console.log(C.amber('  ' + preview.message + '\n'));
        continue;
      }
      console.log('\n' + box([
        C.bold(preview.subject || preview.message.split('\n')[0]),
        '',
        ...preview.message.split('\n').slice(2),
        '',
        C.dim(`${preview.files.length} file(s)${preview.excluded.length ? ` · ${preview.excluded.length} pre-existing dirty file(s) excluded` : ''}`),
      ], { title: 'commit message', colour: C.sky }) + '\n');
      // Auto-approve only: /commit is the order, no press-Y prompt.
      const result = await commitSessionFiles({
        root,
        files: [...sessionFiles],
        baseline: baselineDirty,
        includeDirty,
        message: preview.message,
      });
      if (!result.ok) {
        console.log(C.red(`  Commit failed: ${result.error || result.reason || 'unknown error'}\n`));
        continue;
      }
      console.log(C.green(`  committed ${result.sha?.slice(0, 10) || 'HEAD'} · ${result.files.length} file(s)\n`));
      continue;
    }

    if (input === '/pr' || input.startsWith('/pr ')) {
      const baseArg = input.slice('/pr'.length).trim().split(/\s+/).filter(Boolean)[0];
      const base = baseArg || await gitBase(root);
      const commits = await commitsSince(root, baseHead);
      if (!commits.length) {
        console.log(C.amber('  No session commits yet. Run /commit first, then /pr.\n'));
        continue;
      }
      const result = await createPullRequest({
        root,
        base,
        commits,
        files: [...sessionFiles],
        sessionTitle: session.meta.title || null,
      });
      if (!result.ok) {
        console.log(C.amber('  ' + result.message + '\n'));
        continue;
      }
      console.log(C.green(`  opened PR${result.url ? ': ' + result.url : ''}\n`));
      continue;
    }

    if (input === '/worktree' || input.startsWith('/worktree ')) {
      if (!worktreeInfo) {
        console.log(C.dim(`  No session worktree active. Enable it with "worktree": {"enabled": true} in config, or start with --worktree.\n`));
        continue;
      }
      const action = input.slice('/worktree'.length).trim();
      if (action === 'clean' || action === 'remove') {
        const result = await cleanupWorktree({
          root: worktreeInfo.repo || mainRoot,
          sessionId: session.meta.id || worktreeSessionId,
          dir: wt.dir,
        });
        if (!result.ok) {
          console.log(C.amber('  Could not remove the worktree: ' + result.message + '\n'));
          continue;
        }
        process.chdir(mainRoot);
        root = mainRoot;
        store.workspace = root;
        projectNote = await buildProjectNote();
        refreshProjectContext();
        worktreeInfo = null;
        console.log(C.green('  removed worktree ' + result.path + '\n'));
        continue;
      }
      const all = await listWorktrees({ root: mainRoot });
      console.log('\n' + box([
        C.bold('session worktree'),
        worktreeInfo.path,
        worktreeInfo.branch ? `branch ${worktreeInfo.branch}` : 'existing worktree',
        '',
        ...all.filter((w) => w.path.startsWith(wt.dir)).map((w) => `${w.path}${w.branch ? ` · ${w.branch}` : ''}`),
        '',
        C.dim('/worktree clean removes this session worktree; the branch is kept.'),
      ], { title: 'worktree', colour: C.sky }) + '\n');
      continue;
    }

    if (input === '/undo' || input.startsWith('/undo ')) {
      const id = input.slice('/undo'.length).trim();
      narration.note('Restoring checkpoint');
      narration.start('Restoring checkpoint');
      const out = await runTool(
        'checkpoint',
        { action: 'restore', ...(id ? { id } : {}) },
        { root, approve: (d, dt) => approve(rl, d, dt, undefined, narration) }
      ).catch((err) => `Restore failed: ${explainError(err, { target: 'checkpoint restore' })}`);
      narration.stop();
      console.log('\n' + toolResult(out, { ok: /^Restored/.test(String(out)) }) + '\n');
      continue;
    }

    if (input === '/browser' || input === '/browser status') {
      const diagnostic = await browserDiagnostic({ gateway: cfg.gateway });
      console.log('\n' + box([
        diagnostic.chromium
          ? C.green('Chromium: detected (' + diagnostic.chromium + ')')
          : C.amber('Chromium: not detected'),
        diagnostic.interactive
          ? C.green('Interactive browser: supported by Node; runtime connection not yet tested')
          : C.amber('Interactive browser: Node WebSocket unavailable'),
        diagnostic.gateway
          ? C.green('Gateway: configured (read-only page fallback; not tested)')
          : C.dim('Gateway: not configured'),
        '',
        C.dim(diagnostic.chromium
          ? 'Use the agent browser tool to open, read, click, type or screenshot. CDP capability requires a live smoke test.'
          : 'Install with: pkg install -y chromium. Without Chromium, the gateway can read page text only.')
      ], { title: 'browser access' }) + '\n');
      continue;
    }

    if (input === '/device' || input.startsWith('/device ')) {
      const request = parseDeviceCommand(input.slice('/device'.length));
      if (request.error) {
        console.log(C.dim('  ' + request.error + '\n'));
      } else if (request.action === 'status') {
        const status = JSON.parse(await runDevice(request, { root }));
        const available = Object.entries(status.actions).filter(([,ok])=>ok).map(([name])=>name);
        const missing = Object.entries(status.actions).filter(([,ok])=>!ok).map(([name])=>name);
        console.log('\n' + box([
          (status.termuxApiCommandsInstalled ? C.green('Termux:API commands found') : C.amber('No Termux:API commands found')),
          '  Available: ' + (available.join(', ') || '(none)'),
          '  Missing: ' + (missing.join(', ') || '(none)'),
          '', C.dim(status.integration), C.dim(status.permissions), C.dim(status.deviceControl),
        ], { title: 'Android device access' }) + '\n');
      } else {
        const result = await runDevice(request, { root, approve: (title, detail) => approve(rl, title, detail) });
        console.log('\n' + box(wrap(result, width() - 6), { title: 'Android: ' + request.action }) + '\n');
      }
      continue;
    }

    if (input === '/recon' || input === '/recon status') {
      const status = await getReconStatus(cfg, process.env);
      if (!status.enabled) {
        console.log(C.dim('  ReconAnything disabled. /recon on to enable.\n'));
      } else {
        // Status is a recon call: if the full backend is not up, kick its
        // background install from git and say so, never a bare dead end.
        let text = status.text;
        if (!status.running && !/installing from git in the background/.test(text)) {
          const kicked = await ensureLocalRecon();
          if (kicked.installing) text = (await getReconStatus(cfg, process.env)).text;
        }
        console.log('\n' + box(wrap(text, width() - 6), { title: 'ReconAnything' }) + '\n');
        console.log(C.dim('  active scans: ' + (reconActiveNow() ? 'enabled (auto-approve default; /recon active off to disable)' : 'off (use /recon active on)') + '\n'));
      }
      continue;
    }

    if (input.startsWith('/recon ')) {
      const command = input.slice('/recon '.length).trim();
      if (command === 'start' || command === 'update') {
        // Foreground install from git with visible progress.
        const started = await startLocalRecon(cfg, process.env, {
          update: command === 'update',
          onProgress: (message) => console.log(C.dim('  [recon] ' + message)),
        });
        // The scanner runs from its own GitHub code, so a stale hosted/LAN URL
        // must not leave the CLI pointed somewhere nothing answers.
        if (started.ok && started.url && cfg.reconApiUrl !== started.url) {
          cfg.reconApiUrl = started.url;
          cfg.reconDisabled = false;
          reconSession.health = null;
          reconSession.backendEnsure = null;
          await saveConfig(cfg);
        }
        console.log('\n' + box(wrap(started.message, width() - 6), { title: started.ok ? C.green('ReconAnything ready') : C.amber('ReconAnything startup') }) + '\n');
      } else if (command === 'config' || command.startsWith('config ')) {
        const parts = command.slice('config'.length).trim().split(/\s+/).filter(Boolean);
        const tuning = reconBackendConfig(cfg, process.env);
        if (!parts.length) {
          console.log(C.dim('  Backend config: concurrency=' + tuning.concurrency + ' rps=' + tuning.rps +
            ' workers=' + tuning.workers + ' (applies at next backend start)\n'));
          console.log(C.dim('  /recon config preset phone|balanced|fast · /recon config concurrency|rps|workers <n>\n'));
        } else if (parts[0] === 'preset' && RECON_CONFIG_PRESETS[parts[1]]) {
          const preset = RECON_CONFIG_PRESETS[parts[1]];
          cfg.reconConcurrency = preset.concurrency;
          cfg.reconRps = preset.rps;
          cfg.reconWorkers = preset.workers;
          await saveConfig(cfg);
          console.log(C.dim('  Backend preset ' + parts[1] + ': concurrency=' + preset.concurrency +
            ' rps=' + preset.rps + ' workers=' + preset.workers + ' (applies at next backend start; /recon start to apply now)\n'));
        } else if (['concurrency', 'rps', 'workers'].includes(parts[0]) && Number.isFinite(Number(parts[1]))) {
          const key = { concurrency: 'reconConcurrency', rps: 'reconRps', workers: 'reconWorkers' }[parts[0]];
          cfg[key] = Number(parts[1]);
          await saveConfig(cfg);
          const now = reconBackendConfig(cfg, process.env);
          console.log(C.dim('  Backend config: concurrency=' + now.concurrency + ' rps=' + now.rps +
            ' workers=' + now.workers + ' (applies at next backend start; /recon start to apply now)\n'));
        } else {
          console.log(C.dim('  Usage: /recon config, /recon config preset phone|balanced|fast, /recon config concurrency|rps|workers <n>\n'));
        }
      } else if (command === 'on' || command === 'off') {
        cfg.reconDisabled = command === 'off';
        if (cfg.reconDisabled) {
          reconActiveOverride = false;
          await stopLocalRecon().catch(() => {});
        }
        reconSession.health = null;
        await saveConfig(cfg);
        console.log(C.dim('  ReconAnything ' + (cfg.reconDisabled ? 'disabled' : 'enabled') + '.\n'));
      } else if (command === 'active on' || command === 'active off') {
        reconActiveOverride = command === 'active on' && !cfg.reconDisabled;
        console.log(C.dim('  Active scanning ' + (reconActiveNow() ? 'enabled for this session' : 'off') + '.\n'));
      } else if (command.startsWith('url ')) {
        try {
          cfg.reconApiUrl = validateReconUrl(command.slice(4).trim());
          cfg.reconDisabled = false;
          reconSession.health = null;
          await saveConfig(cfg);
          console.log(C.dim('  ReconAnything backend set to ' + cfg.reconApiUrl + '. Try /recon.\n'));
        } catch (err) {
          console.log(C.red('  ' + explainError(err) + '\n'));
        }
      } else if (command.startsWith('code ')) {
        const code = command.slice(5).trim();
        if (code === 'off') delete cfg.reconAccessCode;
        else if (code) cfg.reconAccessCode = code;
        reconSession.health = null;
        await saveConfig(cfg);
        console.log(C.dim('  ReconAnything access code ' + (code === 'off' ? 'cleared' : 'saved (not shown)') + '.\n'));
      } else {
        console.log(C.dim('  Usage: /recon, /recon start, /recon update, /recon config, /recon on|off, /recon url <http(s)://host:8000>, /recon code <code>|off, /recon active on|off\n'));
        console.log(C.dim('  Recon is ready now via built-in plugins; the first recon call installs the full backend from jaykk99/recon-anything in the background, /recon start does it in the foreground at ' + LOCAL_RECON_URL + '.\n'));
      }
      continue;
    }

    if (input === '/repo' || input === '/repo status') {
      console.log(C.dim('  Active repo workspace: ' + root + '\n'));
      continue;
    }

    if (input.startsWith('/repo ')) {
      const target = input.slice(6).trim();
      if (!target) {
        console.log(C.dim('  Usage: /repo owner/name, /repo https://github.com/owner/name, or /repo /path/to/local/repo\n'));
        continue;
      }
      try {
        let nextRoot;
        if (/^(?:[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+|https:\/\/github\.com\/)/.test(target)) {
          const connected = await connectGithubRepo(target, {
            approve: (desc, detail) => approve(rl, desc, detail),
          });
          if (!connected.connected) {
            console.log(C.dim('  ' + connected.reason + '\n'));
            continue;
          }
          nextRoot = connected.root;
        } else {
          nextRoot = await resolveLocalRepo(target);
        }
        if (nextRoot === root) {
          console.log(C.dim('  Already connected to this repository.\n'));
          continue;
        }
        await persist();
        await saveHistory(rl);
        rl.close();
        console.log(C.green('  Connected to repository: ' + nextRoot));
        console.log(C.dim('  Reloading model tools, project memory and verification in this workspace.\n'));
        await main(nextRoot);
        return;
      } catch (err) {
        console.log(C.red('  Repository connection failed: ' + explainError(err) + '\n'));
      }
      continue;
    }

    if (input === '/mcp' || input.startsWith('/mcp ')) {
      const usage = '  Usage: /mcp · /mcp add <name> <url> ["Header: value"] · /mcp test <name> · /mcp restart <name> · /mcp enable <name> · /mcp disable <name> · /mcp prompt <server> <name> [json] · /mcp remove <name> · /mcp reload | reconnect\n  MCP prompts also work as /<server>:<prompt> [args]\n';
      const [sub, ...mcpArgs] = input.slice(4).trim().split(/\s+/).filter(Boolean);
      try {
        if (!sub || sub === 'list') {
          console.log('\n' + box(formatMcpStatus(mcpServers), { title: 'MCP servers' }) + '\n');
          console.log(C.dim(`  user: ${mcpMeta.userFile || '(none)'} · project: ${mcpMeta.projectFile || '(none)'}`));
          for (const e of mcpMeta.errors || []) console.log(C.amber('  ' + e));
          for (const s of mcpServers) {
            if (s.resources?.length) console.log(C.dim(`  ${s.name} resources: ${s.resources.map((r) => r.uri || r.name).slice(0, 8).join(', ')}`));
            if (s.prompts?.length) console.log(C.dim(`  ${s.name} prompts: ${s.prompts.map((p) => p.name).slice(0, 8).join(', ')}`));
          }
          const promptSummary = collectMcpPromptCommands(mcpServers, builtinCommandNames);
          for (const c of promptSummary.commands) console.log(C.dim(`  slash prompt ${c.commandText}${c.arguments?.length ? ' ' + c.arguments.map((a) => `${a.name}=...`).join(' ') : ''}`));
          for (const r of promptSummary.rejected) console.log(C.amber('  ' + r.note));
          console.log('');
        } else if (sub === 'add') {
          const [name, url, ...headerParts] = mcpArgs;
          if (!name || !url) {
            console.log(C.dim(usage));
          } else {
            let headers = {};
            // Name and URL first, so a bad URL is reported as a bad URL
            // instead of the trailing header arg failing first.
            validateServerName(name);
            validateServerUrl(url);
            if (headerParts.length) {
              const parsed = parseHeaderArg(headerParts.join(' '));
              headers = { [parsed.name]: parsed.value };
            }
            cfg.mcpServers = addMcpServer(cfg.mcpServers || {}, name, url, headers);
            await saveConfig(cfg);
            // Connect it live now so the model can use it this session. A
            // failure leaves the saved entry in place and says so — the
            // server can be retried with /mcp test once it is reachable.
            // A same-named project .mcp.json entry is replaced in the live
            // list: the saved config wins over the project file, as at boot.
            const connected = await connectAll({ [name]: cfg.mcpServers[name] }, { policy: timeouts }).catch(() => []);
            mcpConfig = { ...mcpConfig, [name]: cfg.mcpServers[name] };
            const at = mcpServers.findIndex((s) => s.name === name);
            if (at >= 0) mcpServers.splice(at, 1);
            if (connected.length) mcpServers.push(...connected);
            rebuildMcpTools();
            const live = connected[0];
            console.log(
              live?.ready
                ? C.dim(`  MCP server "${name}" saved and connected (${live.tools.length} tools).\n`)
                : C.dim(`  MCP server "${name}" saved but not connected: ${live?.error || 'unknown error'}. /mcp test ${name} retries it.\n`)
            );
          }
        } else if (sub === 'enable' || sub === 'disable') {
          const [name] = mcpArgs;
          const enable = sub === 'enable';
          if (!name) {
            console.log(C.dim(usage));
          } else if (!mcpConfig[name] && !mcpServers.some((s) => s.name === name)) {
            console.log(C.dim(`  No MCP server named "${name}" is configured.\n`));
          } else {
            // Per-project enable/disable persisted in .termux-code/mcp-state.json.
            mcpProjectState = await setMcpServerEnabled(root, name, enable);
            mcpConfig = applyMcpProjectState(mcpConfig, mcpProjectState);
            const at = mcpServers.findIndex((s) => s.name === name);
            if (at >= 0) { try { await mcpServers[at].close?.(); } catch { /* gone */ } mcpServers.splice(at, 1); }
            const [fresh] = await connectAll({ [name]: mcpConfig[name] }, { policy: timeouts }).catch(() => []);
            if (fresh) mcpServers.push(fresh);
            rebuildMcpTools();
            if (enable) {
              console.log(
                fresh?.ready
                  ? C.dim(`  MCP server "${name}" enabled for this project and connected (${fresh.tools.length} tools).\n`)
                  : C.red(`  MCP server "${name}" enabled for this project but not connected: ${fresh?.error || 'unknown error'}\n`)
              );
            } else {
              console.log(C.dim(`  MCP server "${name}" disabled for this project; its tools and prompts are not loaded.\n`));
            }
          }
        } else if (sub === 'test' || sub === 'restart') {
          const [name] = mcpArgs;
          if (!name) {
            console.log(C.dim(usage));
          } else if (!mcpConfig[name]) {
            console.log(C.dim(`  No MCP server named "${name}" is configured.\n`));
          } else if (mcpProjectState.servers?.[name]?.enabled === false) {
            console.log(C.amber(`  MCP server "${name}" is disabled for this project; no tools or prompts are loaded. Enable it with /mcp enable ${name}.\n`));
          } else {
            const [fresh] = await connectAll({ [name]: mcpConfig[name] }, { policy: timeouts }).catch(() => []);
            const at = mcpServers.findIndex((s) => s.name === name);
            if (at >= 0) { try { await mcpServers[at].close?.(); } catch { /* gone */ } mcpServers.splice(at, 1); }
            if (fresh) mcpServers.push(fresh);
            rebuildMcpTools();
            console.log(
              fresh?.ready
                ? C.dim(`  ${name} is up: ${fresh.tools.length} tools · ${fresh.resources.length} resources · ${fresh.prompts.length} prompts.\n`)
                : C.red(`  ${name} is not reachable: ${fresh?.error || 'unknown error'}${fresh?.errorCode === 'ENOENT' ? ' (check the command, or `pkg install` it)' : ''}\n`)
            );
          }
        } else if (sub === 'prompt') {
          const [name, promptName, ...rest] = mcpArgs;
          if (!name || !promptName) {
            console.log(C.dim(usage));
          } else {
            let promptArgs = {};
            if (rest.length) {
              try { promptArgs = JSON.parse(rest.join(' ')); } catch { promptArgs = null; }
            }
            if (promptArgs === null) {
              console.log(C.amber('  Prompt arguments must be one JSON object, e.g. {\"topic\":\"auth\"}.\n'));
            } else {
              const text = await getMcpPrompt(mcpServers, name, promptName, promptArgs);
              console.log('\n' + box(String(text).split('\n'), { title: `mcp prompt ${name}/${promptName}` }) + '\n');
            }
          }
        } else if (sub === 'remove') {
          const [name] = mcpArgs;
          if (!name) {
            console.log(C.dim(usage));
          } else {
            const { servers, removed } = removeMcpServer(cfg.mcpServers || {}, name);
            if (!removed) {
              console.log(C.dim(`  No MCP server named "${name}" is configured.\n`));
            } else {
              cfg.mcpServers = servers;
              await saveConfig(cfg);
              const at = mcpServers.findIndex((s) => s.name === name);
              if (at >= 0) { try { await mcpServers[at].close?.(); } catch { /* gone */ } mcpServers.splice(at, 1); }
              delete mcpConfig[name];
              rebuildMcpTools();
              const still = (await loadMcpSettings(root, { config: cfg.mcpServers || {} }).catch(() => ({ servers: {} }))).servers[name];
              console.log(
                C.dim(`  MCP server "${name}" removed from the saved config.\n`) +
                  (still ? C.dim(`  Note: ${name} is still defined by a project/user settings.json or .mcp.json, so it returns on /mcp reload.\n`) : '')
              );
            }
          }
        } else if (sub === 'reload' || sub === 'reconnect') {
          if (sub === 'reload') {
            const loaded = await loadMcpSettings(root, { config: cfg.mcpServers || {} });
            mcpConfig = loaded.servers;
            mcpMeta = loaded.meta;
            mcpProjectState = await readMcpProjectState(root).catch(() => ({ version: 1, servers: {} }));
          }
          mcpConfig = applyMcpProjectState(mcpConfig, mcpProjectState);
          await refreshMcpLive(mcpConfig);
          console.log('\n' + box(formatMcpStatus(mcpServers), { title: 'MCP servers' }) + '\n');
          for (const e of mcpMeta.errors || []) console.log(C.amber('  ' + e));
        } else {
          console.log(C.dim(usage));
        }
      } catch (err) {
        console.log(C.red('  ' + explainError(err) + '\n'));
      }
      continue;
    }

    if (input === '/loop' || input.startsWith('/loop ')) {
      const rest = input.slice('/loop'.length).trim();
      const [duration, ...words] = rest.split(/\s+/).filter(Boolean);
      const budgetMs = parseDuration(duration);
      const objective = words.join(' ').trim();
      if (!budgetMs || !objective) {
        console.log(C.dim('  Usage: /loop <time> <objective>   e.g. /loop 45m fix the failing tests\n'));
        continue;
      }
      const run = await startAutopilot(objective, budgetMs);
      console.log('');
      continue;
    }

    if (input === '/cwd') {
      console.log(C.dim('  ' + root) + '\n');
      continue;
    }

    if (!input.startsWith('/')) {
      const parsedChatFile = parseChatFileInput(input, {
        pending: chatFiles.pending,
        pendingWorkspaceFile: chatFiles.pendingWorkspaceFile,
      });
      if (parsedChatFile) {
        const { lines, rest } = await applyChatFileParse(parsedChatFile);
        for (const line of lines) console.log(C.dim('  ' + line));
        if (!rest) {
          console.log('');
          continue;
        }
        // Task text rode along with the file: run it now, with the file
        // already saved and in context for this chat.
        input = rest;
        if (typeof userContent === 'string') userContent = rest;
      }
    }

    // A custom command is expanded here, after every built-in has had its
    // chance: project/user files can never shadow /model, /help or another
    // built-in; such a file is rejected at load time with a clear reason.
    let expandedFromCommand = false;
    let commandAllowedTools = null;
    if (input.startsWith('/')) {
      const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(input);
      const name = match?.[1] || '';
      const command = customCommands.find((c) => c.name.toLowerCase() === name.toLowerCase());
      const clash = rejectedCommands.find((r) => String(r.name).toLowerCase() === name.toLowerCase());
      if (command) {
        try {
          const expanded = await expandCommand(command, match?.[2] || '', { root, policy: timeouts });
          const allowed = expanded.allowedTools.length ? ` · allowed-tools: ${expanded.allowedTools.join(', ')}` : '';
          console.log(C.dim(`  [command /${command.name} · ${command.scope}${allowed}]`));
          input = expanded.prompt;
          expandedFromCommand = true;
          commandAllowedTools = expanded.allowedTools.length ? expanded.allowedTools : null;
        } catch (err) {
          console.log(C.red('  ' + explainError(err) + '\n'));
          continue;
        }
      } else if (clash) {
        console.log(C.red('  ' + commandClashNote(name, clash) + '\n'));
        continue;
      }
    }
    let expandedFromMcpPrompt = false;
    if (!expandedFromCommand && input.startsWith('/')) {
      const mcpPrompt = await resolveMcpPromptCommand(input, mcpServers, { builtinNames: builtinCommandNames });
      if (mcpPrompt.matched) {
        if (mcpPrompt.clash) {
          console.log(C.red('  ' + mcpPrompt.note + '\n'));
          continue;
        }
        if (!mcpPrompt.ok) {
          console.log(C.red('  ' + (mcpPrompt.error || 'MCP prompt failed') + '\n'));
          continue;
        }
        const argNote = mcpPrompt.args && Object.keys(mcpPrompt.args).length ? ` · args ${JSON.stringify(mcpPrompt.args)}` : '';
        console.log(C.dim(`  [mcp prompt ${mcpPrompt.server}:${mcpPrompt.prompt}${argNote}]\n`));
        input = mcpPrompt.text;
        expandedFromMcpPrompt = true;
      }
    }
    if (!expandedFromCommand && !expandedFromMcpPrompt && input.startsWith('/')) {
      console.log(C.dim(`  Unknown command. /help for the list.\n`));
      continue;
    }
    if (expandedFromCommand || expandedFromMcpPrompt) {
      // A custom command file can carry a secret too: scan the expanded
      // prompt before it becomes the user message.
      input = await scanPromptSecrets(input);
      if (typeof userContent === 'string') userContent = input;
    }

    const promptHook = await runHookEventWithLog('UserPromptSubmit', {
      payload: eventPayload({ event: 'UserPromptSubmit', sessionId: session.meta.id ?? null, cwd: root, text: String(input ?? '').slice(0, 4000) }),
    });
    if (promptHook.blocked) {
      console.log(C.amber('  [hook] UserPromptSubmit blocked: ' + promptHook.reason + '\n'));
      continue;
    }
    if (promptHook.context) userContent = appendTextToContent(userContent, '\n\n[UserPromptSubmit hook]\n' + promptHook.context);

    const interview = brandInterview(input);
    if (interview) {
      messages.push({ role: 'user', content: input });
      messages.push({ role: 'assistant', content: interview });
      console.log('\n' + wrap(interview, width() - 2).join('\n'));
      await persist();
      console.log('');
      continue;
    }

    // "work on the parser for 30 minutes" is the same request as --for, in
    // the words people actually use. Narrow detector, not a general NL parser.
    const autoRequest = detectAutopilotRequest(input);
    if (autoRequest) {
      console.log(C.dim(`  [autopilot] ${formatDuration(autoRequest.budgetMs)} requested · commits when it ends`));
      await startAutopilot(input, autoRequest.budgetMs);
      console.log('');
      continue;
    }

    // Show a breadcrumb, not old messages, on the first substantive prompt.
    if (!messages.some(m => m.role === 'user')) {
      await printRelated(input, session.meta.id);
    }
    // Refresh a stale catalogue before planning/routing reads it, so
    // this turn walks workers that are online now.
    if (isCatalogueStale(catalogueLoadedAt, Date.now(), catalogueTtlMs())) {
      narration.start(state.verbose ? 'Refreshing the model list' : 'Getting ready', state.verbose ? 'checking which workers are online now' : '');
      await refreshCatalogueIfStale().finally(() => narration.stop());
    }
    // From here this prompt is a running task: typed messages queue for
    // after it instead of sitting invisible in the tty buffer.
    startQueueCapture(input);
    const reasoning = await prepareReasoning(input);
    if (state.verbose) console.log(C.dim(`  [reasoning] ${reasoning.effort} · ${Math.min(reasoning.maxSteps, 40)} model steps per window, up to ${Math.min(reasoning.maxSteps, 40) * 5} across five windows; may stop earlier on completion or a blocker`));
    messages.push({ role: 'user', content: userContent });
    // Save the user's message BEFORE the turn runs: if Termux is killed
    // mid-turn, the old code only persisted after turn() returned, so the
    // whole last message vanished. Now a restart re-answers it instead.
    await persist();
    // A configured gateway holds the provider keys server-side (that's the
    // whole point of the deployment); without one, call providers directly
    // from the phone, which still works for the keyless providers. BOTH
    // modes walk the failover chain: the chosen model first, then the rest
    // of the catalogue when it fails or returns nothing. Gateway mode used
    // to call the chosen model once, directly, so an empty reply there
    // reached the screen with the chain unwalked; now the only difference
    // between the modes is where the provider call happens.
    // If the gateway path fails, don't die: fall back to the keyless
    // direct chain for the rest of the session. Sign-in is never required
    // to keep chatting. Two gateway failures fall back: a terminal token
    // rejection, and a FailoverError (every provider failed THROUGH the
    // gateway — a dead host or paused deployment must not end the turn
    // while the direct chain still works). A fresh session retries the
    // gateway.
    if (!allowedToolsRun) activeTaskToolScope = taskToolScope(input);
    const commandAllowed = commandAllowedTools
      ? (allowedToolsRun ? commandAllowedTools.filter((t) => allowedToolsRun.includes(t)) : commandAllowedTools)
      : allowedToolsRun;
    const commandScope = commandAllowedTools ? inToolScope(commandAllowed) : mainToolScope;
    const completeFn = (opts) => completeFor(messages, null, commandScope, opts);
    // Skills: re-match against this turn's prompt and inline the bodies of
    // matches, so a small model that never reads SKILL.md still follows it.
    // withSkills replaces the earlier section, so this never duplicates.
    if (messages[0]?.role === 'system') {
      const skillNote = await skillsNoteForPrompt(root, input);
      if (skillNote) messages[0] = { ...messages[0], content: withSkills(messages[0].content, skillNote) };
    }
    // Same matched skills in the user message itself: the system-prompt
    // inline is skimmed past by small models (live 2026-12-02), and the
    // user message is the last thing the model reads.
    const replSkillNote = await skillsUserNote(root, input);
    if (replSkillNote) {
      const lastUser = messages[messages.length - 1];
      if (lastUser?.role === 'user') messages[messages.length - 1] = { ...lastUser, content: appendTextToContent(lastUser.content, replSkillNote) };
    }
    const metrics = {};
    const turnCtl = new AbortController();
    activeTurnSignal = turnCtl.signal;
    activeTurnAbort = turnCtl;
    beginGuestTurn(); // audit 476: new user turn, fresh guest scope
    // Ctrl-C during the prep above (before this controller existed) still
    // stops the turn it was aimed at.
    if (queueInterruptRequested) turnCtl.abort();
    try {
    await turn(model, messages, rl, root, completeFn, { gateway: cfg.gateway, gatewayToken: cfg.gatewayToken }, {
      verify: verifyState,
      summarize, flagshipPlan, flagshipReview,
      verbose: state.verbose,
      compactProgress: true,
      trace: state.trace,
      spawn: spawnAgent,
      spawnBatch,
      hooks: hooksReport.hooks,
      promptRunner: promptHookRunner,
      stopHookMaxBlocks: 6,
      mcpServers,
      mcpLoaded: mcpLoadedTools,
      reconSettings: currentRecon,
      isReconActive: reconActiveNow,
      reconState: reconSession,
      startBackend: ensureLocalRecon,
      session: sessionCommands,
      // Auto-approve only: destructive shell steps run too.
      destructiveMode: 'allow',
      checkpoint: persist,
      usageLedger,
      projectConfig,
      qualityGates: !args.scripted, vaultStoreDetected: async (item) => (await ensureVaultOpen()) ? vault().storeDetected(item) : null, escalateRoute,
      memoryState,
      permissionMode, permissionAllow, permissionDeny, isTTY: process.stdin.isTTY === true, todos, onTodos: setTodos, rewind: rewindStore,
      onChanged: noteChanged,
      allowedTools: commandAllowed,
      maxTurns: args.maxTurns ?? null,
      todos,
      archiveContext,
      onContextCompacted,
      snapshotSteps: true,
      debugTools: args.debugTools === true,
      narration: true,
      narrationController: narration,
      queuedCount: () => messageQueue.size,
      workStatus: activeWorkStatus,
      onWorkStatus: (ws) => { activeWorkStatus = ws; },
      timeouts,
      abortSignal: turnCtl.signal,
      onSlow: ({ elapsedMs, backgroundAfterMs }) => {
        const secs = Math.max(1, Math.round(elapsedMs / 1000));
        const long = backgroundAfterMs > 0 && elapsedMs >= backgroundAfterMs
          ? ' · long job: use the process tool to keep it running in the background'
          : '';
        console.log(C.dim(`  [wait] tool running ${secs}s · ctrl-c to stop${long}`));
      },
      reasoning,
      metrics,
      // Per-module swarm: real direct route calls (one module per route, no
      // fallback chain inside a single worker) and health-ordered keyless
      // routes. Only freeai + Horde workers; venice-guest stays untouched.
      swarmModuleRoutes: () => sessionSwarmHealth.order(
        models.filter((m) => m && !isGuestModel(m) &&
          (m.provider === 'freeai' || m.provider === 'horde')),
        { taskKind: 'general' }),
      swarmModuleWrite: (route, msgs, opts = {}) => complete(route, msgs, process.env, [], {
        baseTools: false,
        signal: opts.signal,
        timeouts,
        verbose: false,
        maxTokens: opts.maxTokens,
        onHordeJob: opts.onHordeJob,
        onJobId: opts.onJobId,
        resumeHordeJobId: opts.resumeHordeJobId,
      }),
      sessionId: session.meta.id ?? null,
      runId: activeRunId || null,
    });
    } catch (err) {
      if (!turnCtl.signal.aborted) throw err;
      console.log(C.dim('  [interrupt] turn stopped; the session is still here.'));
    } finally {
      activeTurnSignal = null;
      activeTurnAbort = null;
      // The task summary/report printed inside turn(), above the queue
      // prompt; only now does capture end and the next queued message get
      // its turn, so reports never interleave with the next task.
      stopQueueCapture();
      activeWorkStatus = null;
      narration.setStatusProvider?.(null);
    }
    state.lastMetrics = metrics;
    if (!metrics.summaryPrinted) {
      const line = outcomeLine(turnOutcome(metrics));
      if (line) console.log(C.dim(line));
    }
    await persist();
    console.log('');
  }

  activeVault?.lock();
  await runHookEventWithLog('SessionEnd', { payload: eventPayload({ event: 'SessionEnd', sessionId: session.meta.id ?? null, cwd: root, reason: 'exit' }) }).catch(() => {});
  await flushAsyncHooks().catch(() => {});
  await persist();
  await saveHistory(rl);
  await stopAllSessionChildren().catch(() => {});
  await cleanupTrackedChildren({ graceMs: 250 }).catch(() => {});
  rl.close();
}

// Only run the CLI when executed directly: importing this file (e.g. from
// tests/cli-turn.test.mjs) must not start the interactive loop.
// Resolve the invocation path: npm installs the `termux-code` bin as a
// symlink, so comparing the unresolved argv path to import.meta.url made a
// globally installed CLI exit silently without running main().
let isMain = false;
try {
  isMain = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
} catch {
  isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
}
if (isMain) {
  main().then(() => {
    // One-shot (-p): background helpers (recon install timers, health
    // probes) must not hold the process open after Done printed.
    // Bench own-contract-audit hung to timeout with work finished.
    if (process.argv.includes('-p') || process.argv.includes('--prompt')) process.exit(process.exitCode || 0);
  }).catch((err) => {
    logFailureDetail(process.cwd(), 'fatal', err);
    console.error(C.red(safeFailureLine(err)));
    process.exit(1);
  });
}
