import { companionTitles, type CompanionArea } from '@matemind/protocol'
import { expect, expectTypeOf, it } from 'vitest'
import type { ApiClient } from '@/api/client'

type Operations = {
    [K in keyof ApiClient]: ApiClient[K] extends (...args: never[]) => Promise<unknown> ? K : never
}[keyof ApiClient]

// Audit inventory only. This file never ships to the model or grants permission.
// A new Web operation must be inventoried, but is NOT callable until an explicit
// adapter validates inputs, rechecks policy and defines its evidence contract.
const inventory = {
    attention: [], // Projection over sessions, tasks and groups. No new API.
    people: [
        'getEmployees', 'getEmployeesOverview', 'getEmployee', 'createEmployee', 'updateEmployee', 'reorderEmployees',
        'updateEmployeeItem', 'mergeEmployeeItem',
        'deleteEmployee', 'wakeEmployee', 'spawnEmployeeClone', 'getEmployeeSessions', 'generateEmployeeMemory',
        'syncEmployeeMemory', 'maintainEmployee', 'getEmployeeIdentity', 'saveEmployeeIdentity',
        'getEmployeeMemory', 'getEmployeeMetrics', 'getEmployeeReviews', 'generateEmployeeReview',
        'scoreEmployeeReview'
    ],
    schedules: [
        'getSchedules', 'getSchedule', 'createSchedule', 'updateSchedule', 'deleteSchedule', 'runScheduleNow'
    ],
    tasks: [
        'getTasks', 'getTask',
        'createTask', 'getTaskFile', 'updateTask', 'deleteTask', 'reviseTaskDraft', 'askTaskDecision',
        'answerTaskDecision', 'restartTaskSubtask', 'reopenTask', 'taskVerdict', 'confirmTask', 'retryTaskGuide',
        'addTaskMember', 'removeTaskMember'
    ],
    groups: [
        'getGroups', 'getGroup', 'createGroup', 'addGroupMember', 'removeGroupMember', 'updateGroup',
        'deleteGroup', 'getGroupMessages', 'getGroupConversationTurns', 'getGroupConversationTurnMessages',
        'postGroupMessage', 'getGroupNote', 'updateGroupNote', 'refreshGroupNote', 'broadcastGroupNote'
    ],
    memory: [
        'getMemory', 'updateMemory', 'getMemories', 'editMemoryItem', 'confirmMemoryItem',
        'confirmAllMemoryItems', 'readUserMessagesForMemory', 'dismissMemoryItem', 'searchMemories',
        'relatedMemories', 'previewMemoryMerge', 'mergeMemories', 'undoMemoryMerge', 'archiveMemories',
        'maintainMemories', 'deleteMemoryItem', 'updateMemoryCapture', 'importMemoryMd', 'harvestClaudeMemories'
    ],
    reviews: [
        'getReviewLoops', 'getReviewLoop', 'createReviewLoop', 'updateReviewLoop', 'deleteReviewLoop',
        'cancelReviewLoop', 'pauseReviewLoop', 'startReviewRound', 'submitReviewWorkerOutput',
        'submitReviewVerdict', 'initiateReviewLoop', 'continueReviewLoop'
    ],
    gallery: [
        'getReportShares', 'getGallery', 'getHandbooks', 'getGalleryCandidates', 'getGalleryCandidateBuckets',
        'getGalleryByToken', 'openHandbook', 'putGalleryEntry', 'removeGalleryEntry'
    ],
    queue: [
        'getQueueStatus', 'getCodexStatus', 'getQueue', 'getCodexQueue', 'enqueueQueueMessage',
        'enqueueCodexMessage', 'removeQueueItem', 'removeCodexQueueItem', 'moveQueueItem', 'moveCodexQueueItem',
        'updateQueueItem', 'clearQueue', 'clearCodexQueue', 'stopAndPreserveCodexQueue', 'getUsageOverview',
        'getSessionUsage'
    ],
    files: [
        'getGitStatus', 'getGitDiffNumstat', 'getGitDiffFile', 'readGitSnapshot', 'searchSessionFiles',
        'readSessionFile', 'downloadSessionFile', 'listSessionDirectory', 'uploadFile', 'deleteUploadFile'
    ],
    accounts: [
        'getMachineCodexCredentials', 'exportMachineCodexCredentials', 'importMachineCodexCredentials',
        'saveCurrentMachineCodexCredentials', 'activateMachineCodexCredential', 'deleteMachineCodexCredential',
        'getClaudeAccounts', 'saveClaudeAccounts', 'checkClaudeAccount', 'switchClaudeAccount'
    ],
    machines: [
        'getMachines', 'updateMachine', 'checkMachinePathsExists'
    ],
    voice: [
        'askCompanion', 'resolveCompanion', 'getDictationStatus', 'sendDictationChunk', 'transcribeAudio',
        'fetchVoiceToken', 'voiceRoomFetch', 'getCompanionJournal', 'saveCompanionJournal', 'clearCompanionJournal'
    ],
    settings: [
        'authenticate', 'bind', 'getExperimentalSettings', 'updateExperimentalSettings',
        'getReportDomainSettings', 'updateReportDomainSettings', 'getProjectOfflineSettings',
        'getBackup', 'updateBackup', 'testBackup', 'runBackup', 'pushReportTexts', 'getBackupKey',
        'getCleanup', 'updateCleanup', 'listCleanup', 'restoreCleaned',
        'getNewSessionDefaults', 'saveNewSessionDefaults', 'updateProjectOfflineSettings',
        'getPushVapidPublicKey', 'subscribePushNotifications', 'unsubscribePushNotifications', 'setVisibility',
        'setPermissionMode', 'approvePermission', 'denyPermission', 'updateEventSubscription'
    ],
    sessions: [
        'getSessions', 'getSession', 'getPreviewUrlHistory', 'setSessionPreviewUrl', 'getMessages',
        'getConversationTurns', 'getConversationTurnMessages', 'resumeSession', 'spawnSessionFromExisting',
        'sendMessage', 'controlTeam', 'abortSession', 'archiveSession', 'switchSession', 'setModel',
        'setThinkEffort', 'setServiceTier', 'setCollaborationMode', 'setModelMode', 'spawnSession',
        'getSlashCommands', 'getSkills', 'getSessionMcpServers', 'renameSession', 'updateSessionTags',
        'deleteSession'
    ]
} as const satisfies Record<Exclude<CompanionArea, 'device'>, readonly Operations[]>

it('accounts for every async client operation in one domain, without exposing raw methods to the model', () => {
    expectTypeOf<typeof inventory[keyof typeof inventory][number]>().toEqualTypeOf<Operations>()
    const names = Object.values(inventory).flat()
    expect(new Set(names).size).toBe(names.length)
    expect(Object.keys(inventory).sort()).toEqual(Object.keys(companionTitles).filter(k => k !== 'device').sort())
})
