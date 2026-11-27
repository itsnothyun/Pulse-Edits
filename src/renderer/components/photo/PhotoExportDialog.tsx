import { useEffect, useState } from 'react'
import { Download, X } from 'lucide-react'
import type { ExportOptions } from '../../lib/photo/types'
import { Dialog, DialogFooter } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { Segmented } from '../ui/Segmented'
import { TextInput } from '../ui/Field'
import { Callout } from '../ui/Callout'
import { PhotoSlider } from './PhotoSlider'

interface PhotoExportDialogProps {
  defaultName: string
  width: number
  height: number
  exporting: boolean
  error: string | null
  onExport: (options: ExportOptions) => Promise<void>
  onClose: () => void
}

export function PhotoExportDialog({
  defaultName,
  width,
  height,
  exporting,
  error,
  onExport,
  onClose
}: PhotoExportDialogProps): React.JSX.Element {
  const [format, setFormat] = useState<ExportOptions['format']>('image/jpeg')
  const [quality, setQuality] = useState(94)
  const [fileName, setFileName] = useState(defaultName)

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
            Export Full-Resolution Photo
          </h2>
          <p className="mt-0.5 font-mono text-2xs tabular text-ink-subtle">
            Native output · {width} × {height} px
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
        <Button
          variant="primary"
          loading={exporting}
          icon={<Download className="h-3.5 w-3.5" />}
          onClick={() =>
            void onExport({
              format,
              quality: quality / 100,
              fileName: fileName.trim() || defaultName
            })
          }
        >
          Export Full Resolution
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
