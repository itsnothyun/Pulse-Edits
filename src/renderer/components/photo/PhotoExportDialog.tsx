import { useEffect, useState } from 'react'
import { Download, Send, X } from 'lucide-react'
import type { ExportOptions } from '../../lib/photo/types'
import { Dialog, DialogFooter } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { Segmented } from '../ui/Segmented'
import { TextInput } from '../ui/Field'
import { Callout } from '../ui/Callout'
import { PhotoSlider } from './PhotoSlider'
import { exportFrames, type ExportFrame } from '../../lib/photo/export-frames'
import { usePhotoAnalysisStore } from '../../store/use-photo-analysis-store'

interface PhotoExportDialogProps {
  defaultName: string
  width: number
  height: number
  exporting: boolean
  error: string | null
  onExport: (options: ExportOptions) => Promise<void>
  /** Save this frame to the Stills folder and open Post to Instagram. */
  onPost?: (options: ExportOptions) => Promise<void>
  onClose: () => void
}

export function PhotoExportDialog({
  defaultName,
  width,
  height,
  exporting,
  error,
  onExport,
  onPost,
  onClose
}: PhotoExportDialogProps): React.JSX.Element {
  const [format, setFormat] = useState<ExportOptions['format']>('image/jpeg')
  const [quality, setQuality] = useState(94)
  const [fileName, setFileName] = useState(defaultName)
  const [frame, setFrame] = useState<ExportFrame>('original')
  const smartCrops = usePhotoAnalysisStore((s) => s.analysis?.smartCrops ?? null)
  const plans = exportFrames(width, height, smartCrops)
  const plan = plans.find((p) => p.frame === frame) ?? plans[0]

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !exporting) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [exporting, onClose])

  return (
    <Dialog
      panelClassName="max-w-md"
      aria-labelledby="photo-export-title"
      onBackdropMouseDown={() => {
        if (!exporting) onClose()
      }}
    >
      <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-4">
        <div>
          <h2 id="photo-export-title" className="text-base font-semibold text-ink">
            Export still
          </h2>
          <p className="mt-0.5 font-mono text-2xs tabular text-ink-subtle">
            Native output · {plan.width} × {plan.height} px
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          aria-label="Close export dialog"
          disabled={exporting}
          onClick={onClose}
          icon={<X className="h-4 w-4" />}
        />
      </div>

      <div className="space-y-4 px-5 py-4">
        {error && <Callout tone="danger">{error}</Callout>}

        <div className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">Frame</p>
          <Segmented<ExportFrame>
            label="Export frame"
            size="sm"
            value={frame}
            onChange={setFrame}
            options={plans.map((p) => ({ value: p.frame, label: p.frame === 'original' ? 'Original' : p.frame }))}
          />
          <p className="text-2xs text-ink-subtle" data-testid="photo-export-frame-hint">
            {plan.frame === 'original'
              ? 'The whole photo.'
              : `${plan.label}, framed around ${smartCrops?.basis === 'faces' ? 'the faces' : smartCrops?.basis === 'subject' ? 'the subject' : 'the centre'}.`}
            {!plan.allFacesInside && ' Not everyone fits in this shape.'}
          </p>
        </div>

        <div className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">Format</p>
          <Segmented<ExportOptions['format']>
            label="Export image format"
            value={format}
            onChange={setFormat}
            options={[
              { value: 'image/png', label: 'PNG (Lossless)' },
              { value: 'image/jpeg', label: 'JPEG' },
              { value: 'image/webp', label: 'WebP' }
            ]}
          />
        </div>

        {format !== 'image/png' && (
          <PhotoSlider
            label="Compression Quality"
            value={quality}
            min={60}
            max={100}
            defaultValue={94}
            unit="%"
            onChange={setQuality}
          />
        )}

        <div className="space-y-1.5">
          <label htmlFor="photo-export-name" className="text-xs font-medium text-ink-muted">
            File name
          </label>
          <TextInput
            id="photo-export-name"
            value={fileName}
            onChange={(e) => setFileName(e.target.value)}
            placeholder="bridgeclip-flash-edit"
          />
        </div>
      </div>

      <DialogFooter>
        <Button variant="ghost" disabled={exporting} onClick={onClose}>
          Cancel
        </Button>
        {onPost && (
          <Button
            disabled={exporting}
            icon={<Send className="h-3.5 w-3.5" />}
            onClick={() =>
              void onPost({
                format: 'image/jpeg',
                quality: 0.94,
                fileName: `${fileName.trim() || defaultName}${plan.suffix}`,
                ...(plan.box ? { crop: plan.box } : {})
              })
            }
          >
            Post to Instagram
          </Button>
        )}
        <Button
          variant="primary"
          loading={exporting}
          icon={<Download className="h-3.5 w-3.5" />}
          onClick={() =>
            void onExport({
              format,
              quality: quality / 100,
              fileName: `${fileName.trim() || defaultName}${plan.suffix}`,
              ...(plan.box ? { crop: plan.box } : {})
            })
          }
        >
          Export Full Resolution
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
