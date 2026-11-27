import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, Loader2, Send, X } from 'lucide-react'
import { getApi } from '../../lib/ipc'
import { cn, errorMessage, localFileUrl } from '../../lib/utils'
import { useSettingsStore } from '../../store/use-settings-store'
import { ensureAccountsLoaded, useAccountsStore } from '../../store/use-accounts-store'
import { usePostsStore } from '../../store/use-posts-store'
import { isPostableAccount } from '../../../shared/zernio'
import { scheduleError, type PostClipResult, type PostProgress } from '../../../shared/zernio-posts'
import {
  INSTAGRAM_ALT_TEXT_MAX,
  INSTAGRAM_COLLABORATORS_MAX,
  INSTAGRAM_FEED_MIN_ASPECT,
  instagramPhotoProblems,
  type PhotoInfo
} from '../../../shared/photo-posts'
import { AccountPicker, defaultScheduleValue, localTimeZone } from '../PostDialog'
import { Button } from '../ui/Button'
import { Callout } from '../ui/Callout'
import { Dialog, DialogFooter } from '../ui/Dialog'
import { Field, TextArea, TextInput, WELL } from '../ui/Field'
import { ProgressBar } from '../ui/ProgressBar'
import { Segmented } from '../ui/Segmented'

const CAPTION_MAX = 2200

export interface PhotoPostDialogProps {
  /** Library images (in <library>/Stills), in slide order. */
  imagePaths: string[]
  /** For the post history: the photo or collage name. */
  title: string
  onClose: () => void
}

type Phase = 'editing' | 'sending' | 'done'

/**
 * Post a Stills photo, a collage carousel or a Story to Instagram through the
 * user's Zernio workspace. Main re-checks everything; this shows the same
 * rules inline so problems are visible before posting.
 */
export function PhotoPostDialog({ imagePaths, title, onClose }: PhotoPostDialogProps): React.JSX.Element {
  const zernioConfigured = useSettingsStore((s) => s.zernioConfigured)
  const { accounts, profiles, loaded, loading, error: accountsError, load } = useAccountsStore()
  const [attemptId] = useState(() => crypto.randomUUID())
  const attemptRef = useRef(attemptId)
  const [dims, setDims] = useState<({ width: number; height: number } | null)[]>(() => imagePaths.map(() => null))
  const [selected, setSelected] = useState<string[]>([])
  const [story, setStory] = useState<boolean | null>(null)
  const [caption, setCaption] = useState('')
  const [altText, setAltText] = useState('')
  const [firstComment, setFirstComment] = useState('')
  const [collaborators, setCollaborators] = useState('')
  const [mode, setMode] = useState<'now' | 'schedule'>('now')
  const [scheduleValue, setScheduleValue] = useState(defaultScheduleValue)
  const [phase, setPhase] = useState<Phase>('editing')
  const [progress, setProgress] = useState<PostProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<PostClipResult | null>(null)
  const titleId = useId()
  const fieldId = useId()

  useEffect(() => { if (zernioConfigured) void ensureAccountsLoaded() }, [zernioConfigured])
  useEffect(() => getApi().zernio.posts.onProgress((update) => {
    if (update.attemptId === attemptRef.current) setProgress(update)
  }), [])

  const instagram = useMemo(() => accounts.filter((a) => a.platform === 'instagram'), [accounts])
  const profileNames = useMemo(() => new Map(profiles.map((p) => [p.id, p.name])), [profiles])
  const chosen = instagram.filter((a) => selected.includes(a.id) && isPostableAccount(a))

  // Tall single photos default to a Story (the feed shows nothing taller than 4:5).
  const first = dims[0]
  const tall = first ? first.width / first.height < INSTAGRAM_FEED_MIN_ASPECT - 0.01 : false
  const asStory = story ?? (imagePaths.length === 1 && tall)

  const infos: PhotoInfo[] = dims.map((d) => ({ width: d?.width ?? 1, height: d?.height ?? 1, bytes: 0, type: 'jpeg' }))
  const problems = dims.every(Boolean) ? instagramPhotoProblems(infos, asStory) : []
  const handles = collaborators.split(/[,\s]+/).map((h) => h.replace(/^@/, '')).filter(Boolean)
  const scheduledAt = mode === 'schedule' ? new Date(scheduleValue).getTime() : NaN
  const scheduleProblem = mode === 'schedule' ? scheduleError(scheduledAt, Date.now()) : null
  const issues = [
    ...(chosen.length === 0 ? ['Choose an Instagram account.'] : []),
    ...problems,
    ...(handles.length > INSTAGRAM_COLLABORATORS_MAX ? [`Up to ${INSTAGRAM_COLLABORATORS_MAX} collaborators.`] : []),
    ...(scheduleProblem ? [scheduleProblem] : [])
  ]
  const ready = phase === 'editing' && issues.length === 0 && dims.every(Boolean)

  const submit = async (): Promise<void> => {
    if (!ready) return
    setPhase('sending'); setError(null); setProgress(null)
    try {
      const outcome = await getApi().photoAnalysis.publishPhotos({
        attemptId,
        imagePaths,
        title,
        caption,
        targets: chosen.map((a) => ({ platform: 'instagram', accountId: a.id })),
        timing: mode === 'now' ? { mode: 'now' } : { mode: 'schedule', scheduledFor: new Date(scheduledAt).toISOString(), timezone: localTimeZone() },
        instagram: {
          story: asStory,
          ...(altText.trim() && !asStory ? { altText: altText.trim() } : {}),
          ...(firstComment.trim() && !asStory ? { firstComment: firstComment.trim() } : {}),
          ...(handles.length && !asStory ? { collaborators: handles } : {})
        }
      })
      if (outcome.post) usePostsStore.getState().upsert(outcome.post)
      setResult(outcome)
      setPhase('done')
    } catch (err) {
      // The uploads are kept: posting again with this dialog reuses them.
      setError(errorMessage(err, 'Could not post to Instagram.'))
      setPhase('editing')
    }
  }

  const kind = asStory ? 'Story' : imagePaths.length > 1 ? `carousel of ${imagePaths.length}` : 'photo'
  return (
    <Dialog panelClassName="max-w-xl" aria-labelledby={titleId} onBackdropMouseDown={() => { if (phase !== 'sending') onClose() }}>
      <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-4">
        <div>
          <h2 id={titleId} className="text-base font-semibold text-ink">Post to Instagram</h2>
          <p className="mt-0.5 text-2xs text-ink-subtle">{title} · {kind}</p>
        </div>
        <Button size="sm" variant="ghost" iconOnly aria-label="Close" disabled={phase === 'sending'} onClick={onClose} icon={<X className="h-4 w-4" />} />
      </div>

      <div className="max-h-[70vh] space-y-4 overflow-y-auto px-5 py-4">
        {/* Slides in order, as they will swipe. */}
        <div className="flex gap-2 overflow-x-auto pb-1" aria-label="Slides">
          {imagePaths.map((path, i) => (
            <img
              key={path}
              src={localFileUrl(path)}
              alt={`Slide ${i + 1}`}
              className="glass-tile h-28 w-auto shrink-0 rounded-lg object-cover"
              onLoad={(e) => {
                const { naturalWidth: width, naturalHeight: height } = e.currentTarget
                setDims((cur) => cur.map((d, k) => (k === i ? { width, height } : d)))
              }}
            />
          ))}
        </div>

        {!zernioConfigured ? (
          <Callout tone="warning">Connect your Zernio key in Settings, then your Instagram account on the Accounts page, to post from Pulse.</Callout>
        ) : (
          <>
            {accountsError && <Callout tone="danger" action={<Button size="sm" onClick={() => void load()}>Retry</Button>}>{accountsError.message}</Callout>}
            {loaded && instagram.length === 0 && (
              <Callout tone="info">No Instagram account is connected. Connect a Business or Creator account on the Accounts page.</Callout>
            )}
            {instagram.length > 0 && (
              <Field label="Account">
                <AccountPicker
                  accounts={instagram}
                  selected={selected}
                  onChange={setSelected}
                  profileName={(a) => profileNames.get(a.profileId ?? '') ?? null}
                  reasonFor={(a) => (isPostableAccount(a) ? null : a.needsReconnect ? 'Reconnect this account on the Accounts page first.' : 'Zernio reports this account can’t post right now.')}
                />
              </Field>
            )}
            {loading && !loaded && <p className="flex items-center gap-2 text-xs text-ink-subtle"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading accounts…</p>}
          </>
        )}

        <div className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">Post as</p>
          <Segmented<'feed' | 'story'>
            label="Post as"
            value={asStory ? 'story' : 'feed'}
            onChange={(v) => setStory(v === 'story')}
            options={[
              { value: 'feed', label: imagePaths.length > 1 ? 'Carousel' : 'Feed post' },
              { value: 'story', label: 'Story', disabled: imagePaths.length > 1 ? 'A Story takes one photo' : undefined }
            ]}
          />
          {asStory && <p className="text-2xs text-ink-subtle">Stories show the photo only: no caption, alt text or first comment.</p>}
        </div>

        {!asStory && (
          <>
            <Field label="Caption" htmlFor={`${fieldId}-caption`} hint={`${caption.length}/${CAPTION_MAX}`}>
              <TextArea id={`${fieldId}-caption`} value={caption} maxLength={CAPTION_MAX} rows={3} onChange={(e) => setCaption(e.target.value)} placeholder="Write a caption" />
            </Field>
            <Field label="Alt text" htmlFor={`${fieldId}-alt`} hint="Describes the photos for people using screen readers.">
              <TextInput id={`${fieldId}-alt`} value={altText} maxLength={INSTAGRAM_ALT_TEXT_MAX} onChange={(e) => setAltText(e.target.value)} placeholder="e.g. Three film stills of a night drive" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="First comment" htmlFor={`${fieldId}-comment`}>
                <TextInput id={`${fieldId}-comment`} value={firstComment} onChange={(e) => setFirstComment(e.target.value)} placeholder="Optional" />
              </Field>
              <Field label="Collaborators" htmlFor={`${fieldId}-collab`} hint={`Up to ${INSTAGRAM_COLLABORATORS_MAX} usernames`}>
                <TextInput id={`${fieldId}-collab`} value={collaborators} onChange={(e) => setCollaborators(e.target.value)} placeholder="@friend" />
              </Field>
            </div>
          </>
        )}

        <div className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">When</p>
          <Segmented<'now' | 'schedule'> label="When to post" value={mode} onChange={setMode} options={[{ value: 'now', label: 'Post now' }, { value: 'schedule', label: 'Schedule' }]} />
          {mode === 'schedule' && (
            <input
              type="datetime-local"
              value={scheduleValue}
              onChange={(e) => setScheduleValue(e.target.value)}
              aria-label="Publish date and time"
              className={cn('mt-2 h-9 rounded-full px-3 font-mono text-xs tabular text-ink [color-scheme:dark] focus:outline-none', WELL)}
            />
          )}
        </div>

        {phase === 'editing' && issues.length > 0 && selected.length > 0 && (
          <ul className="space-y-1 text-xs text-warning">{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
        )}
        {error && <Callout tone="danger">{error}</Callout>}
        {phase === 'sending' && (
          <div className="space-y-1.5" role="status">
            <p className="text-xs text-ink-muted">{progress?.phase === 'publishing' ? 'Sending to Instagram…' : 'Uploading…'}</p>
            <ProgressBar value={progress ? progress.transferred / Math.max(1, progress.total) : 0} />
          </div>
        )}
        {phase === 'done' && result && (
          <Callout tone={result.outcome === 'failed' ? 'danger' : result.outcome === 'partial' || result.outcome === 'duplicate' ? 'warning' : 'success'}>{result.message}</Callout>
        )}
      </div>

      <DialogFooter>
        {phase === 'done' ? (
          <Button variant="primary" icon={<Check className="h-3.5 w-3.5" />} onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="ghost" disabled={phase === 'sending'} onClick={onClose}>Cancel</Button>
            <Button variant="primary" loading={phase === 'sending'} disabled={!ready} icon={<Send className="h-3.5 w-3.5" />} onClick={() => void submit()}>
              {mode === 'schedule' ? 'Schedule' : 'Post'}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  )
}
