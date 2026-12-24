import { useEffect, useRef, useState, type DragEvent } from 'react'
import { ApiError, upload } from '../api'
import { t } from '../i18n'

// While mounted, a file dropped where nothing takes it does not make the browser open it (and lose the page).
export function useNoFileOpen() {
  useEffect(() => {
    const stop = (e: Event) => e.preventDefault()
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    return () => {
      window.removeEventListener('dragover', stop)
      window.removeEventListener('drop', stop)
    }
  }, [])
}

// True when a drag carries files from the computer (not text or a link from the page).
export function hasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer.types).includes('Files')
}

// Uploads each file to the user's Files, one at a time, stopping at the first failure.
// Returns the paths that made it and the error, if any. `each` is told which file is uploading. `pathOf` names the
// file in Files (default: its name, flat); the team page keeps a folder's structure under teams/<id>/ (teamUpload.ts).
export async function uploadFiles(
  files: File[],
  each?: (name: string) => void,
  pathOf: (f: File) => string = (f) => f.name,
): Promise<{ done: string[]; error: string }> {
  const done: string[] = []
  for (const f of files) {
    const path = pathOf(f)
    each?.(path)
    try {
      await upload(path, f)
      done.push(path)
    } catch (e) {
      const why = e instanceof ApiError && e.status === 413 ? t('not enough storage') : (e as Error).message
      return { done, error: `${path}: ${why}` }
    }
  }
  return { done, error: '' }
}

// A box to drop files on (or click to choose them). Each file is uploaded to the user's Files,
// then onUploaded gets the paths of the ones that made it.
export default function FileDrop({ onUploaded }: { onUploaded: (paths: string[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useNoFileOpen()

  async function send(files: File[]) {
    if (busy || files.length === 0) return
    setError('')
    const r = await uploadFiles(files, setBusy)
    setBusy('')
    setError(r.error)
    if (input.current) input.current.value = ''
    if (r.done.length) onUploaded(r.done)
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    setOver(false)
    send(Array.from(e.dataTransfer.files))
  }

  return (
    <div>
      <div
        className={`file-drop${over ? ' over' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        {busy ? t('Uploading {name}…', { name: busy }) : t('Drop files here, or click to choose')}
      </div>
      <input ref={input} type="file" multiple hidden onChange={(e) => send(Array.from(e.target.files ?? []))} />
      {error && <p className="error">{error}</p>}
    </div>
  )
}
