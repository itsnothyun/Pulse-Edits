import type { FolderAccessStatus, RecentMediaItem, RecentMediaKind, RecentMediaPreview } from '../shared/recent-media'
import type { StillsSessionFile, StillsSessionPart, StillsSessionSnapshot } from '../shared/stills-session'
import type { JevThresholdSettings } from '../shared/jev-settings'
import type { LibraryClipTarget } from '../shared/library-posting'
import type { AutomationReviewResult } from '../shared/automations'
import type { CandidateEdit, EditorProgressSummary, EditorSession } from '../shared/clip-editor'
import type { JobOutput } from '../shared/job-output'
import type { EditAudit } from '../shared/editorial'
import type { PhotoAnalysisResult } from '../shared/photo-analysis'
import type { PostPhotosRequest } from '../shared/photo-posts'
import type { AiRelightModel, AiRelightRequest, AiRelightResult, LocalRelightStatus } from '../shared/photo-ai-relight'
import type { PublicTrendingSource, SavedSound, TrendingIpcResult, TrendingQuery, TrendingResult } from '../shared/trending-sounds'
import type { MontageExport, MontageInput, MontagePlan, MontageProgress, MontageResult, MontageSession, MontageStartRequest } from '../shared/montage'
import type { SoundAnalysis, SoundErrorCode, SoundImportProgress, SoundPreview, SoundTrack } from '../shared/sound-link'
import { contextBridge, ipcRenderer } from 'electron'
import type {
  ZernioConnectOptions,
  ZernioConnectResult,
  ZernioConnectStart,
  ZernioOverview,
  ZernioPendingConnect,
  ZernioPlatform,
  ZernioProfile,
  ZernioSyncResult,
  ZernioStatusCheck
} from '../shared/zernio'
import type { ClipMediaInfo, PostClipRequest, PostClipResult, PostProgress, PostRecord, PostsRefreshResult, TikTokCreatorInfo, TikTokLegalLink } from '../shared/zernio-posts'
import type { ClipJobRequest, JobSnapshot } from '../shared/jobs'
import type { MetadataEnhancement, AutomationSourceGroup, AutomationBatchResult, AutomationSourceContext, Automation, AutomationUpdate, AutomationTikTokReview, AutomationTikTokReviewUpdate } from '../shared/automations'
import type { LibraryClipPostingStatus, LibraryEnhancementOptions, LibraryRunPostingCounts } from '../shared/library-posting'
import type { OpenRouterCatalog } from '../shared/openrouter-models'
import type { UpdateState } from '../shared/updates'
import type { OutputStorageUsage } from '../shared/output-storage'
import type { YouTubePreview } from '../shared/youtube-preview'
import type {
  PhotoRelightKeyStatus,
  PhotoRelightRequest,
  PhotoRelightResponse,
  PhotoSaveExportRequest,
  PhotoSaveExportResponse,
  PhotoSetRelightKeyResponse
} from '../shared/photo-editor'
import type {
  AppDataScope,
  AssistantConversation,
  AssistantConversationSummary,
  AssistantEvent,
  AssistantNavigationPage,
  AssistantPreferences,
  AssistantCliProviderId,
  AssistantProviderId,
  AssistantProviderStatus,
  AssistantSignInState
} from '../shared/assistant'

export interface ClipSettings extends JevThresholdSettings {
  openrouterConfigured: boolean
  zernioConfigured: boolean
  jevEnabled: string
  jevVisualContext: string
  sourceContextWebResearch: string
  outputDirectory: string
  pythonPath: string
  customVocabulary: string
  sportsVision: string
  scoreboardOcr: string
  sportsModelDir: string
}

export type { ClipJobRequest, JobSnapshot } from '../shared/jobs'

export interface HistoryEntry {
  editorProject?: boolean
  candidateCount?: number
  favorite?: boolean
  jobId: string
  date: string
  videoTitle: string
  clipCount: number
  status: 'completed' | 'failed' | 'cancelled' | 'running' | 'interrupted' | 'incomplete'
  outputDir: string
  totalCostUsd: number | null
  finishedAt: string | null
  durationMs: number | null
  errorMessage: string | null
}

export interface ToolStatus {
  python: boolean
  pythonDeps: boolean
  pythonPath: string
  pythonError: string | null
  pythonHint?: string | null
  pythonRepairCommand?: string | null
  ffmpeg: boolean
  ffmpegCaptions: boolean
  ffprobe: boolean
  ytdlp: boolean
  engine: boolean
  enginePath: string
  bridgeRunner: boolean
  bridgePath: string
}

export interface GlassLensRect { x: number; y: number; width: number; height: number; radius: number; animated: boolean }

export interface BridgeClipAPI {
  /** Native Liquid Glass (macOS 26+). */
  glass: {
    native: boolean
    /** Place the lens under the selected sidebar row; null hides it. */
    lens: (rect: GlassLensRect | null) => Promise<boolean>
  }
  source: { youtubePreview: (url: string, details?: boolean) => Promise<YouTubePreview> }
  /** Chat with the user's own Claude Code or Codex, signed in with their subscription. */
  assistant: {
    status: (fresh?: boolean) => Promise<AssistantProviderStatus[]>
    onStatus: (cb: (status: AssistantProviderStatus) => void) => () => void
    preferences: () => Promise<AssistantPreferences>
    savePreferences: (preferences: Partial<AssistantPreferences>) => Promise<AssistantPreferences>
    conversations: () => Promise<AssistantConversationSummary[]>
    conversation: (id: string) => Promise<AssistantConversation | null>
    deleteConversation: (id: string) => Promise<AssistantConversationSummary[]>
    running: () => Promise<string[]>
    send: (message: { conversationId: string | null; provider: AssistantProviderId; model: string; text: string }) => Promise<{ conversationId: string; messageId: string }>
    stop: (conversationId: string) => Promise<void>
    approve: (requestId: string, allowed: boolean) => Promise<void>
    /** Copy the provider's install or sign-in command. */
    copyCommand: (provider: AssistantCliProviderId, which: 'install' | 'signIn') => Promise<boolean>
    onEvent: (cb: (event: AssistantEvent) => void) => () => void
    signIn: {
      start: (provider: AssistantCliProviderId) => Promise<AssistantSignInState>
      state: (provider: AssistantCliProviderId) => Promise<AssistantSignInState>
      submitCode: (provider: AssistantCliProviderId, code: string) => Promise<void>
      cancel: (provider: AssistantCliProviderId) => Promise<void>
      openPage: (provider: AssistantCliProviderId) => Promise<boolean>
      onState: (cb: (state: AssistantSignInState) => void) => () => void
    }
  }
  app: {
    /** Main-side data changed (e.g. the assistant edited it); reload what's shown. */
    onDataChanged: (cb: (scope: AppDataScope) => void) => () => void
    /** The assistant asked the window to show a page. */
    onNavigate: (cb: (target: { page: AssistantNavigationPage; runDir: string | null }) => void) => () => void
  }
  editor: {
    open: (path: string) => Promise<EditorSession>
    save: (path: string, revision: number, edits: CandidateEdit[]) => Promise<EditorSession>
    run: (path: string, revision: number, id: string, action: 'review' | 'export' | 'export-all' | 'scan-cameras' | 'scan-beats') => Promise<EditorSession>
    cancel: (path: string) => Promise<void>
    replaceSource: (path: string, revision: number, replacement: string) => Promise<EditorSession>
    /** Status counts only; cheap enough for list rows and polling. */
    progress: (path: string) => Promise<EditorProgressSummary>
    freeMedia: (path: string, revision: number) => Promise<EditorSession>
    /** Main asks the open editor to save before a close or quit continues. */
    onSaveBeforeClose: (callback: () => void) => () => void
    closeReady: (saved: boolean) => Promise<void>
  }
  edits: { inspect: (outputDir: string) => Promise<EditAudit> }
  /** Faces, landmarks, skin and subject masks for the photo editor; runs locally. */
  photoAnalysis: {
    analyze: (image: Uint8Array) => Promise<PhotoAnalysisResult>
    /** Full-resolution PNG of an editor project's source at a time (the editor plays a preview proxy). */
    captureEditorFrame: (run: string, timeMs: number) => Promise<Uint8Array>
    /** Save a still or a collage's slides (in order) to <library>/Stills/<date>/. */
    saveStills: (request: { name: string; images: Uint8Array[] }) => Promise<{ paths: string[]; folder: string }>
    /** Post a photo, carousel or Story to Instagram; progress arrives on zernio.posts.onProgress. */
    publishPhotos: (request: PostPhotosRequest) => Promise<PostClipResult>
    /** Image models on OpenRouter (plus local IC-Light when installed) that can relight a photo. */
    aiRelightModels: (refresh?: boolean) => Promise<AiRelightModel[]>
    /** Relight with local IC-Light or an OpenRouter image model; API keys stay in main. */
    aiRelight: (request: AiRelightRequest) => Promise<AiRelightResult>
    /** Status of the opt-in local IC-Light runtime and pinned model weights. */
    getLocalRelightStatus: () => Promise<LocalRelightStatus>
    /** Explicitly start downloading the optional IC-Light runtime and weights into userData. */
    installLocalRelight: () => Promise<LocalRelightStatus>
    /** Cancel an in-progress local IC-Light installation. */
    cancelLocalRelightInstall: () => Promise<LocalRelightStatus>
    /** Remove the local IC-Light venv and weights from userData. */
    removeLocalRelight: () => Promise<LocalRelightStatus>
    /** Subscribe to live progress updates while installing/removing local IC-Light. */
    onLocalRelightStatus: (callback: (status: LocalRelightStatus) => void) => () => void
  }
  models: { list: (refresh?: boolean) => Promise<OpenRouterCatalog> }
  automations: {
    reviewContent: (id: string, contentId: string, returnToQueue: boolean) => Promise<AutomationReviewResult>
    acknowledgeWarnings: (id: string | null, contentId?: string) => Promise<Automation[]>
    dismissMetadataError: (id: string, contentId: string) => Promise<Automation[]>
    libraryClip: (id: string, contentId: string) => Promise<LibraryClipTarget | null>
    showInFolder: (id: string, contentId: string) => Promise<boolean>
    reorder: (id: string, contentId: string, beforeId: string | null) => Promise<Automation[]>
    enhancementGroups: (id: string) => Promise<AutomationSourceGroup[]>
    enhanceBatch: (id: string, contentIds: string[], key: string, guidance?: string) => Promise<AutomationBatchResult>
    source: (id: string, contentId: string) => Promise<AutomationSourceContext | null>
    enhance: (id: string, contentId: string, options: { source?: AutomationSourceContext | null; research: boolean }) => Promise<Automation[]>
    resolveDraft: (id: string, contentId: string, draftId: string, apply: boolean) => Promise<Automation[]>
    list: () => Promise<Automation[]>
    create: (name: string) => Promise<Automation[]>
    update: (id: string, update: AutomationUpdate) => Promise<Automation[]>
    delete: (id: string) => Promise<Automation[]>
    retryContent: (id: string, contentId: string) => Promise<Automation[]>
    run: (id: string) => Promise<Automation[]>
    addContent: (id: string) => Promise<Automation[]>
    addLibraryClips: (id: string, outputDir: string, clipIndices: number[]) => Promise<Automation[]>
    updateContent: (id: string, contentId: string, update: { title: string; caption: string; returnToQueue?: boolean }) => Promise<Automation[]>
    prepareTikTokReview: (id: string, contentId: string) => Promise<AutomationTikTokReview>
    approveTikTokReview: (id: string, contentId: string, update: AutomationTikTokReviewUpdate) => Promise<Automation[]>
    removeContent: (id: string, contentId: string) => Promise<Automation[]>
  }
  settings: {
    load: () => Promise<ClipSettings>
    /** Pass true to count again instead of reusing a result from the last few seconds. */
    storageUsage: (fresh?: boolean) => Promise<OutputStorageUsage>
    save: (settings: ClipSettings) => Promise<ClipSettings>
    replaceApiKey: (key: 'openrouterApiKey' | 'zernioApiKey', value: string) => Promise<ClipSettings>
    selectOutputDir: () => Promise<string | null>
    /** Pick a local audio file for the highlight music bed, or null. */
    selectMusicFile: () => Promise<string | null>
    /** Pick the folder holding a local ONNX sports model pack, or null. */
    selectSportsModelDir: () => Promise<string | null>
  }
  zernio: {
    checkStatus: () => Promise<ZernioStatusCheck>
    overview: () => Promise<ZernioOverview>
    createProfile: (name: string) => Promise<ZernioProfile>
    /** Live accounts from Zernio, or the cached copy with the reason Zernio couldn't be read. Never rejects for Zernio failures. */
    sync: () => Promise<ZernioSyncResult>
    /** The last synced accounts, from disk (no network). */
    cachedOverview: () => Promise<ZernioOverview | null>
    /** A sign-in still waiting for the browser, e.g. after the window reloaded. */
    pendingConnect: () => Promise<ZernioPendingConnect | null>
    /**
     * Opens the platform's sign-in in the browser; the outcome arrives via onConnectResult when the
     * result is `pending`. `profileId` null uses the default profile (creating one if needed).
     */
    connect: (platform: ZernioPlatform, profileId: string | null, options?: ZernioConnectOptions) => Promise<ZernioConnectStart>
    cancelConnect: () => Promise<void>
    disconnect: (accountId: string) => Promise<void>
    onConnectResult: (callback: (result: ZernioConnectResult) => void) => () => void
    /** The Zernio key was added, replaced or removed; drop anything from the previous workspace. */
    onReset: (callback: (state: { configured: boolean }) => void) => () => void
    /** Posting clips. Uploads, post creation and links run in the main process. */
    posts: {
      probe: (clipPath: string, durationMs: number | null) => Promise<ClipMediaInfo>
      tiktokCreatorInfo: (accountId: string) => Promise<TikTokCreatorInfo>
      /** Uploads the clip and creates the post; progress arrives via onProgress. */
      publish: (request: PostClipRequest) => Promise<PostClipResult>
      cancelUpload: (attemptId: string) => Promise<void>
      onProgress: (callback: (progress: PostProgress) => void) => () => void
      list: () => Promise<PostRecord[]>
      /** Re-reads posts whose status can still change, a few per call. `force` includes ones refreshed recently. */
      refresh: (force: boolean) => Promise<PostsRefreshResult>
      cancel: (postId: string) => Promise<PostRecord[]>
      reschedule: (postId: string, scheduledFor: string, timezone: string) => Promise<PostRecord[]>
      retry: (postId: string) => Promise<PostRecord[]>
      dismiss: (postId: string) => Promise<PostRecord[]>
      open: (postId: string, targetIndex: number) => Promise<void>
      openTikTokLegal: (key: TikTokLegalLink) => Promise<void>
    }
  }
  job: {
    /** Queues a clipping run; it starts right away when a slot is free (`queued: false`). */
    start: (config: ClipJobRequest) => Promise<{ jobId?: string; queued?: boolean; job?: JobSnapshot; error?: string }>
    cancel: (jobId: string) => Promise<boolean>
    /** Every job the main process knows about this session, newest first. */
    list: () => Promise<JobSnapshot[]>
    /** Forget a finished job for this session; its run folder stays in the library. */
    dismiss: (jobId: string) => Promise<boolean>
    /** A fresh snapshot each time any job changes. */
    onUpdate: (callback: (job: JobSnapshot) => void) => () => void
  }
  history: {
    setFavorite: (outputDir: string, favorite: boolean) => Promise<boolean>
    delete: (outputDir: string) => Promise<void>
    deleteClips: (outputDir: string, indices: number[]) => Promise<JobOutput>
    postingStatus: (outputDir: string) => Promise<LibraryClipPostingStatus[]>
    /** Posted counts for many runs at once, for the Library list. */
    postingSummary: (outputDirs: string[]) => Promise<LibraryRunPostingCounts[]>
    setPosted: (outputDir: string, clipIndex: number, posted: boolean) => Promise<boolean>
    metadataSource: (outputDir: string, clipIndex: number) => Promise<AutomationSourceContext | null>
    enhanceMetadata: (outputDir: string, clipIndex: number, options: LibraryEnhancementOptions) => Promise<MetadataEnhancement>
    list: () => Promise<HistoryEntry[]>
    getJob: (outputDir: string) => Promise<Record<string, unknown> | null>
  }
  thumbnails: {
    generate: (videoPath: string, seekSeconds?: number) => Promise<string | null>
  }
  shell: {
    /** Opens a local path with its default app, or an http(s) URL in the browser. */
    openPath: (path: string) => Promise<boolean>
    showItemInFolder: (path: string) => Promise<boolean>
  }
  dialog: {
    selectVideo: () => Promise<string | null>
  }
  /** Stills' Edit and Collage sessions, kept across restarts in userData. */
  stillsSession: {
    load: () => Promise<StillsSessionSnapshot>
    /** `state` null forgets that part. `files` are the session file ids the state uses. */
    save: (part: StillsSessionPart, state: unknown, files: string[]) => Promise<void>
    /** Copies a photo (bytes, or a path the app may read) into the session folder. */
    storeFile: (request: { bytes: Uint8Array } | { path: string }) => Promise<StillsSessionFile>
  }
  /** Recent videos and photos on this Mac, newest first, with cached previews. */
  media: {
    recent: (kind: RecentMediaKind, refresh?: boolean) => Promise<RecentMediaItem[]>
    preview: (path: string) => Promise<RecentMediaPreview>
    /** A listed photo ready for Stills (HEIC/TIFF converted to JPEG). */
    openPhoto: (path: string) => Promise<string>
    /** Desktop/Downloads access on macOS; never shows a prompt by itself. */
    folderAccess: () => Promise<FolderAccessStatus>
    /** The one-time step: macOS asks for each folder back to back, then the lists rescan. */
    requestFolderAccess: () => Promise<FolderAccessStatus>
    openPrivacySettings: () => Promise<boolean>
    /** Fires when folder access changed and the lists should rescan. */
    onChanged: (callback: () => void) => () => void
  }
  clips: {
    bulkExport: (clips: { path: string; name: string }[]) => Promise<{ success: boolean; count: number; failedCount: number; destDir?: string }>
  }
  system: {
    isPackaged: () => Promise<boolean>
    checkTools: () => Promise<ToolStatus>
  }
  diagnostics: {
    getLogPath: () => Promise<string>
    openLogFolder: () => Promise<boolean>
  }
  update: {
    getState: () => Promise<UpdateState>
    /** Every change to the update state, from background checks too. */
    onState: (cb: (state: UpdateState) => void) => () => void
    /** Help → Check for Updates… asks the window to show the Updates row. */
    onShow: (cb: () => void) => () => void
    /** Check now; resolves with the state once the check finishes. */
    check: () => Promise<UpdateState>
    /** Quit and install the downloaded update, then reopen BridgeClip. */
    install: () => Promise<boolean>
    /** macOS: move the app out of the disk image or Downloads so it can update. */
    moveToApplications: () => Promise<boolean>
    /** The GitHub release page for the new version (or this one). */
    openReleaseNotes: () => Promise<boolean>
  }
  changelog: {
    /** Help → Changelog asks the window to show the changelog. */
    onShow: (cb: () => void) => () => void
  }
  acknowledgements: {
    /** App menu → Acknowledgements asks the window to show the credits. */
    onShow: (cb: () => void) => () => void
    /** Opens an upstream project's page (only the hosts the credits use). */
    openLink: (url: string) => Promise<boolean>
    /** Reveals THIRD_PARTY_NOTICES.md and the licence folders in Finder. */
    revealNotices: () => Promise<boolean>
  }
  sound: {
    /** Title, author, duration and thumbnail for a TikTok/YouTube link (no download). */
    preview: (url: string) => Promise<SoundResult<SoundPreview>>
    /** Extract the link's audio into the library's Soundtracks folder. Progress arrives via onProgress. */
    import: (url: string, id: string) => Promise<SoundResult<SoundTrack>>
    cancel: (id: string) => Promise<boolean>
    onProgress: (cb: (progress: SoundImportProgress) => void) => () => void
    recent: () => Promise<Array<SoundTrack & { thumbnail: string | null }>>
    analyze: (path: string) => Promise<SoundResult<SoundAnalysis>>
    trim: (path: string, startMs: number, endMs: number) => Promise<SoundResult<SoundTrack>>
    toolStatus: () => Promise<{ installed: boolean; version: string | null; checkedAt: string | null }>
    updateTool: () => Promise<SoundResult<{ version: string | null; updated: boolean }>>
  }
  /** Create → Montage: analysis, beat-cut planning and rendering run in a worker; one at a time. */
  montage: {
    pickInputs: () => Promise<MontageInput[]>
    pickSound: () => Promise<string | null>
    start: (request: MontageStartRequest) => Promise<MontageResult<MontageSession>>
    regenerate: (seed: number, locks: Array<{ frame: number; moment: string }>) => Promise<MontageResult<MontageSession>>
    retime: (plan: MontagePlan) => Promise<MontageResult<MontageSession>>
    preview: (plan: MontagePlan, sourceMix: boolean) => Promise<MontageResult<string>>
    export: (plan: MontagePlan, options: { codec: 'h264' | 'hevc'; sourceMix: boolean; title?: string }) => Promise<MontageResult<MontageExport>>
    cancel: () => Promise<boolean>
    onProgress: (cb: (progress: MontageProgress) => void) => () => void
  }
  trending: {
    /** The chart for a country/period: cached for a day, last good chart on failure. `force` = manual retry. */
    chart: (query: TrendingQuery, force?: boolean) => Promise<TrendingResult>
    /** Local path of a short preview (downloaded once by main). */
    preview: (id: string) => Promise<TrendingIpcResult<string>>
    /** The public video link "Use" imports the sound from. */
    useLink: (id: string) => Promise<TrendingIpcResult<string>>
    saved: () => Promise<SavedSound[]>
    save: (id: string) => Promise<TrendingIpcResult<SavedSound[]>>
    updateSaved: (id: string, patch: { name?: string | null; tags?: string[] }) => Promise<TrendingIpcResult<SavedSound[]>>
    removeSaved: (id: string) => Promise<TrendingIpcResult<SavedSound[]>>
    reorderSaved: (ids: string[]) => Promise<TrendingIpcResult<SavedSound[]>>
    source: () => Promise<PublicTrendingSource>
    setSource: (update: { active?: 'creative-center' | 'keyed'; endpoint?: string; apiKey?: string }) => Promise<TrendingIpcResult<PublicTrendingSource>>
  }
  photo: {
    selectImage: () => Promise<string | null>
    saveExport: (request: PhotoSaveExportRequest) => Promise<PhotoSaveExportResponse>
    relight: (request: PhotoRelightRequest) => Promise<PhotoRelightResponse>
    relightKeyStatus: () => Promise<PhotoRelightKeyStatus>
    setRelightApiKey: (value: string) => Promise<PhotoSetRelightKeyResponse>
    copyRecipeText: (text: string) => Promise<boolean>
    readRecipeText: () => Promise<string | null>
  }
}

export type SoundResult<T> = { ok: true; value: T } | { ok: false; code: SoundErrorCode; message: string }

function subscribe<T>(channel: string, callback: (data: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, data: T): void => callback(data)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: BridgeClipAPI = {
  sound: {
    preview: (url) => ipcRenderer.invoke('sound:preview', url),
    import: (url, id) => ipcRenderer.invoke('sound:import', url, id),
    cancel: (id) => ipcRenderer.invoke('sound:cancel', id),
    onProgress: (cb) => subscribe('sound:progress', cb),
    recent: () => ipcRenderer.invoke('sound:recent'),
    analyze: (path) => ipcRenderer.invoke('sound:analyze', path),
    trim: (path, startMs, endMs) => ipcRenderer.invoke('sound:trim', path, startMs, endMs),
    toolStatus: () => ipcRenderer.invoke('sound:toolStatus'),
    updateTool: () => ipcRenderer.invoke('sound:updateTool')
  },
  montage: {
    pickInputs: () => ipcRenderer.invoke('montage:pickInputs'),
    pickSound: () => ipcRenderer.invoke('montage:pickSound'),
    start: (request) => ipcRenderer.invoke('montage:start', request),
    regenerate: (seed, locks) => ipcRenderer.invoke('montage:regenerate', seed, locks),
    retime: (plan) => ipcRenderer.invoke('montage:retime', plan),
    preview: (plan, sourceMix) => ipcRenderer.invoke('montage:preview', plan, sourceMix),
    export: (plan, options) => ipcRenderer.invoke('montage:export', plan, options),
    cancel: () => ipcRenderer.invoke('montage:cancel'),
    onProgress: (cb) => subscribe('montage:progress', cb)
  },
  trending: {
    chart: (query, force) => ipcRenderer.invoke('trending:chart', query, force === true),
    preview: (id) => ipcRenderer.invoke('trending:preview', id),
    useLink: (id) => ipcRenderer.invoke('trending:useLink', id),
    saved: () => ipcRenderer.invoke('trending:saved'),
    save: (id) => ipcRenderer.invoke('trending:save', id),
    updateSaved: (id, patch) => ipcRenderer.invoke('trending:updateSaved', id, patch),
    removeSaved: (id) => ipcRenderer.invoke('trending:removeSaved', id),
    reorderSaved: (ids) => ipcRenderer.invoke('trending:reorderSaved', ids),
    source: () => ipcRenderer.invoke('trending:source'),
    setSource: (update) => ipcRenderer.invoke('trending:setSource', update)
  },
  glass: {
    native: process.argv.includes('--pulse-glass'),
    lens: (rect) => ipcRenderer.invoke('glass:lens', rect)
  },
  source: { youtubePreview: (url, details = false) => ipcRenderer.invoke('source:youtubePreview', url, details) },
  assistant: {
    status: (fresh = false) => ipcRenderer.invoke('assistant:status', fresh),
    onStatus: (callback) => subscribe('assistant:status', callback),
    preferences: () => ipcRenderer.invoke('assistant:preferences'),
    savePreferences: (preferences) => ipcRenderer.invoke('assistant:savePreferences', preferences),
    conversations: () => ipcRenderer.invoke('assistant:conversations'),
    conversation: (id) => ipcRenderer.invoke('assistant:conversation', id),
    deleteConversation: (id) => ipcRenderer.invoke('assistant:deleteConversation', id),
    running: () => ipcRenderer.invoke('assistant:running'),
    send: (message) => ipcRenderer.invoke('assistant:send', message),
    stop: (conversationId) => ipcRenderer.invoke('assistant:stop', conversationId),
    approve: (requestId, allowed) => ipcRenderer.invoke('assistant:approve', requestId, allowed),
    copyCommand: (provider, which) => ipcRenderer.invoke('assistant:copyCommand', provider, which),
    onEvent: (callback) => subscribe('assistant:event', callback),
    signIn: {
      start: (provider) => ipcRenderer.invoke('assistant:signIn:start', provider),
      state: (provider) => ipcRenderer.invoke('assistant:signIn:state', provider),
      submitCode: (provider, code) => ipcRenderer.invoke('assistant:signIn:code', provider, code),
      cancel: (provider) => ipcRenderer.invoke('assistant:signIn:cancel', provider),
      openPage: (provider) => ipcRenderer.invoke('assistant:signIn:open', provider),
      onState: (callback) => subscribe('assistant:signIn', callback)
    }
  },
  app: {
    onDataChanged: (callback) => subscribe('app:dataChanged', callback),
    onNavigate: (callback) => subscribe('app:navigate', callback)
  },
  editor: {
    open: (path) => ipcRenderer.invoke('editor:open', path),
    save: (path, revision, edits) => ipcRenderer.invoke('editor:save', path, revision, edits),
    run: (path, revision, id, action) => ipcRenderer.invoke('editor:run', path, revision, id, action),
    cancel: (path) => ipcRenderer.invoke('editor:cancel', path),
    replaceSource: (path, revision, replacement) => ipcRenderer.invoke('editor:replaceSource', path, revision, replacement),
    progress: (path) => ipcRenderer.invoke('editor:progress', path),
    freeMedia: (path, revision) => ipcRenderer.invoke('editor:freeMedia', path, revision),
    onSaveBeforeClose: (callback) => subscribe<void>('editor:saveBeforeClose', () => callback()),
    closeReady: (saved) => ipcRenderer.invoke('editor:closeReady', saved)
  },
  edits: { inspect: (outputDir) => ipcRenderer.invoke('edits:inspect', outputDir) },
  photoAnalysis: {
    analyze: (image) => ipcRenderer.invoke('photo:analyze', image),
    captureEditorFrame: (run, timeMs) => ipcRenderer.invoke('photo:captureEditorFrame', run, timeMs),
    saveStills: (request) => ipcRenderer.invoke('stills:save', request),
    publishPhotos: (request) => ipcRenderer.invoke('zernio:posts:publishPhotos', request),
    aiRelightModels: (refresh = false) => ipcRenderer.invoke('photo:aiRelightModels', refresh),
    aiRelight: (request) => ipcRenderer.invoke('photo:aiRelight', request),
    getLocalRelightStatus: () => ipcRenderer.invoke('photo:getLocalRelightStatus'),
    installLocalRelight: () => ipcRenderer.invoke('photo:installLocalRelight'),
    cancelLocalRelightInstall: () => ipcRenderer.invoke('photo:cancelLocalRelightInstall'),
    removeLocalRelight: () => ipcRenderer.invoke('photo:removeLocalRelight'),
    onLocalRelightStatus: (callback) => subscribe('photo:localRelightStatus', callback)
  },
  models: { list: (refresh = false) => ipcRenderer.invoke('models:list', refresh) },
  automations: {
    reviewContent: (id, contentId, returnToQueue) => ipcRenderer.invoke('automations:reviewContent', id, contentId, returnToQueue),
    acknowledgeWarnings: (id, contentId) => ipcRenderer.invoke('automations:acknowledgeWarnings', id, contentId),
    dismissMetadataError: (id, contentId) => ipcRenderer.invoke('automations:dismissMetadataError', id, contentId),
    libraryClip: (id, contentId) => ipcRenderer.invoke('automations:libraryClip', id, contentId),
    showInFolder: (id, contentId) => ipcRenderer.invoke('automations:showInFolder', id, contentId),
    reorder: (id, contentId, beforeId) => ipcRenderer.invoke('automations:reorder', id, contentId, beforeId),
    enhancementGroups: (id) => ipcRenderer.invoke('automations:enhancementGroups', id),
    enhanceBatch: (id, contentIds, key, guidance) => ipcRenderer.invoke('automations:enhanceBatch', id, contentIds, key, guidance),
    source: (id, contentId) => ipcRenderer.invoke('automations:source', id, contentId),
    enhance: (id, contentId, options) => ipcRenderer.invoke('automations:enhance', id, contentId, options),
    resolveDraft: (id, contentId, draftId, apply) => ipcRenderer.invoke('automations:resolveDraft', id, contentId, draftId, apply),
    list: () => ipcRenderer.invoke('automations:list'),
    create: (name) => ipcRenderer.invoke('automations:create', name),
    update: (id, update) => ipcRenderer.invoke('automations:update', id, update),
    delete: (id) => ipcRenderer.invoke('automations:delete', id),
    retryContent: (id, contentId) => ipcRenderer.invoke('automations:retryContent', id, contentId),
    run: (id) => ipcRenderer.invoke('automations:run', id),
    addContent: (id) => ipcRenderer.invoke('automations:addContent', id),
    addLibraryClips: (id, outputDir, clipIndices) => ipcRenderer.invoke('automations:addLibraryClips', id, outputDir, clipIndices),
    updateContent: (id, contentId, update) => ipcRenderer.invoke('automations:updateContent', id, contentId, update),
    prepareTikTokReview: (id, contentId) => ipcRenderer.invoke('automations:prepareTikTokReview', id, contentId),
    approveTikTokReview: (id, contentId, update) => ipcRenderer.invoke('automations:approveTikTokReview', id, contentId, update),
    removeContent: (id, contentId) => ipcRenderer.invoke('automations:removeContent', id, contentId)
  },
  settings: {
    load: () => ipcRenderer.invoke('settings:load'),
    storageUsage: (fresh) => ipcRenderer.invoke('settings:storageUsage', fresh === true),
    save: (settings) => ipcRenderer.invoke('settings:save', settings),
    replaceApiKey: (key, value) => ipcRenderer.invoke('settings:replaceApiKey', key, value),
    selectOutputDir: () => ipcRenderer.invoke('settings:selectOutputDir'),
    selectMusicFile: () => ipcRenderer.invoke('settings:selectMusicFile'),
    selectSportsModelDir: () => ipcRenderer.invoke('settings:selectSportsModelDir')
  },
  zernio: {
    checkStatus: () => ipcRenderer.invoke('zernio:checkStatus'),
    overview: () => ipcRenderer.invoke('zernio:overview'),
    createProfile: (name) => ipcRenderer.invoke('zernio:profiles:create', name),
    sync: () => ipcRenderer.invoke('zernio:sync'),
    cachedOverview: () => ipcRenderer.invoke('zernio:cachedOverview'),
    pendingConnect: () => ipcRenderer.invoke('zernio:pendingConnect'),
    connect: (platform, profileId, options) => ipcRenderer.invoke('zernio:connect', platform, profileId, options),
    cancelConnect: () => ipcRenderer.invoke('zernio:cancelConnect'),
    disconnect: (accountId) => ipcRenderer.invoke('zernio:disconnect', accountId),
    onConnectResult: (callback) => subscribe('zernio:connectResult', callback),
    onReset: (callback) => subscribe('zernio:reset', callback),
    posts: {
      probe: (clipPath, durationMs) => ipcRenderer.invoke('zernio:posts:probe', clipPath, durationMs),
      tiktokCreatorInfo: (accountId) => ipcRenderer.invoke('zernio:posts:tiktokCreatorInfo', accountId),
      publish: (request) => ipcRenderer.invoke('zernio:posts:publish', request),
      cancelUpload: (attemptId) => ipcRenderer.invoke('zernio:posts:cancelUpload', attemptId),
      onProgress: (callback) => subscribe('zernio:postProgress', callback),
      list: () => ipcRenderer.invoke('zernio:posts:list'),
      refresh: (force) => ipcRenderer.invoke('zernio:posts:refresh', force),
      cancel: (postId) => ipcRenderer.invoke('zernio:posts:cancel', postId),
      reschedule: (postId, scheduledFor, timezone) => ipcRenderer.invoke('zernio:posts:reschedule', postId, scheduledFor, timezone),
      retry: (postId) => ipcRenderer.invoke('zernio:posts:retry', postId),
      dismiss: (postId) => ipcRenderer.invoke('zernio:posts:dismiss', postId),
      open: (postId, targetIndex) => ipcRenderer.invoke('zernio:posts:open', postId, targetIndex),
      openTikTokLegal: (key) => ipcRenderer.invoke('zernio:posts:openTikTokLegal', key)
    }
  },
  job: {
    start: (config) => ipcRenderer.invoke('job:start', config),
    cancel: (jobId) => ipcRenderer.invoke('job:cancel', jobId),
    list: () => ipcRenderer.invoke('jobs:list'),
    dismiss: (jobId) => ipcRenderer.invoke('jobs:dismiss', jobId),
    onUpdate: (callback) => subscribe('jobs:update', callback)
  },
  history: {
    setFavorite: (outputDir, favorite) => ipcRenderer.invoke('history:setFavorite', outputDir, favorite),
    delete: (outputDir) => ipcRenderer.invoke('history:delete', outputDir),
    deleteClips: (outputDir, indices) => ipcRenderer.invoke('history:deleteClips', outputDir, indices),
    postingStatus: (outputDir) => ipcRenderer.invoke('history:postingStatus', outputDir),
    postingSummary: (outputDirs) => ipcRenderer.invoke('history:postingSummary', outputDirs),
    setPosted: (outputDir, clipIndex, posted) => ipcRenderer.invoke('history:setPosted', outputDir, clipIndex, posted),
    metadataSource: (outputDir, clipIndex) => ipcRenderer.invoke('history:metadataSource', outputDir, clipIndex),
    enhanceMetadata: (outputDir, clipIndex, options) => ipcRenderer.invoke('history:enhanceMetadata', outputDir, clipIndex, options),
    list: () => ipcRenderer.invoke('history:list'),
    getJob: (outputDir) => ipcRenderer.invoke('history:getJob', outputDir)
  },
  thumbnails: {
    generate: (videoPath, seekSeconds) => ipcRenderer.invoke('thumbnails:generate', videoPath, seekSeconds)
  },
  shell: {
    openPath: (path) => ipcRenderer.invoke('shell:openPath', path),
    showItemInFolder: (path) => ipcRenderer.invoke('shell:showItemInFolder', path)
  },
  dialog: {
    selectVideo: () => ipcRenderer.invoke('dialog:selectVideo')
  },
  stillsSession: {
    load: () => ipcRenderer.invoke('stillsSession:load'),
    save: (part, state, files) => ipcRenderer.invoke('stillsSession:save', part, state, files),
    storeFile: (request) => ipcRenderer.invoke('stillsSession:storeFile', request)
  },
  media: {
    recent: (kind, refresh) => ipcRenderer.invoke('media:recent', kind, refresh === true),
    preview: (path) => ipcRenderer.invoke('media:preview', path),
    openPhoto: (path) => ipcRenderer.invoke('media:openPhoto', path),
    folderAccess: () => ipcRenderer.invoke('media:folderAccess'),
    requestFolderAccess: () => ipcRenderer.invoke('media:requestFolderAccess'),
    openPrivacySettings: () => ipcRenderer.invoke('media:openPrivacySettings'),
    onChanged: (callback) => subscribe<void>('media:changed', () => callback())
  },
  clips: {
    bulkExport: (clips) => ipcRenderer.invoke('clips:bulkExport', clips)
  },
  system: {
    isPackaged: () => ipcRenderer.invoke('system:isPackaged'),
    checkTools: () => ipcRenderer.invoke('system:checkTools')
  },
  diagnostics: {
    getLogPath: () => ipcRenderer.invoke('diagnostics:getLogPath'),
    openLogFolder: () => ipcRenderer.invoke('diagnostics:openLogFolder')
  },
  update: {
    getState: () => ipcRenderer.invoke('update:getState'),
    onState: (callback) => subscribe('update:state', callback),
    onShow: (callback) => subscribe('update:show', () => callback()),
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.invoke('update:install'),
    moveToApplications: () => ipcRenderer.invoke('update:moveToApplications'),
    openReleaseNotes: () => ipcRenderer.invoke('update:openReleaseNotes')
  },
  changelog: {
    onShow: (callback) => subscribe('changelog:show', () => callback())
  },
  acknowledgements: {
    onShow: (callback) => subscribe('acknowledgements:show', () => callback()),
    openLink: (url) => ipcRenderer.invoke('acknowledgements:openLink', url),
    revealNotices: () => ipcRenderer.invoke('acknowledgements:revealNotices')
  },
  photo: {
    selectImage: () => ipcRenderer.invoke('photo:selectImage'),
    saveExport: (request) => ipcRenderer.invoke('photo:saveExport', request),
    relight: (request) => ipcRenderer.invoke('photo:relight', request),
    relightKeyStatus: () => ipcRenderer.invoke('photo:relightKeyStatus'),
    setRelightApiKey: (value) => ipcRenderer.invoke('photo:setRelightApiKey', value),
    copyRecipeText: (text) => ipcRenderer.invoke('photo:copyRecipeText', text),
    readRecipeText: () => ipcRenderer.invoke('photo:readRecipeText')
  }
}

contextBridge.exposeInMainWorld('bridgeclip', api)
