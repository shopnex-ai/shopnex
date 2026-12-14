// The theme editor's input for an `image` setting: choose one of the shop's images, add one, or paste a URL (all in the
// image picker), or drop a file on the field. The stored value is the URL.
import { ImageIcon, Upload, X } from 'lucide-react'
import { useState } from 'react'
import { ImagePickerDialog, useImageUpload } from '@/components/admin/image-picker'
import { Button } from '@/components/ui/button'
import { isShowableImage, storedImageUrl } from '@/lib/image-url'

export function ImageSetting({
  id,
  value,
  onChange,
}: {
  id: string
  value: string
  onChange: (value: string) => void
}) {
  const [picking, setPicking] = useState(false)
  const [dragging, setDragging] = useState(false)
  const { upload, uploading } = useImageUpload()

  const choose = (url: string) => onChange(storedImageUrl(url, window.location.origin))

  return (
    <div
      className={`space-y-2 rounded-md ${dragging ? 'ring-2 ring-primary ring-offset-2' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        void upload(e.dataTransfer.files[0]).then((saved) => saved && choose(saved.url))
      }}
    >
      {isShowableImage(value) && (
        <img
          src={value}
          alt=""
          referrerPolicy="no-referrer"
          className="h-24 w-full rounded-md border bg-muted object-contain"
        />
      )}
      <div className="flex gap-2">
        <Button id={id} type="button" variant="outline" size="sm" disabled={uploading} onClick={() => setPicking(true)}>
          {value ? <ImageIcon /> : <Upload />}
          {uploading ? 'Uploading…' : value ? 'Replace' : 'Choose image'}
        </Button>
        {value && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange('')}>
            <X />
            Remove
          </Button>
        )}
      </div>
      {value && <p className="truncate text-xs text-muted-foreground">{value}</p>}
      <ImagePickerDialog open={picking} onOpenChange={setPicking} onPick={(image) => choose(image.url)} />
    </div>
  )
}
