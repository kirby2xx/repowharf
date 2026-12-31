import { useState } from 'react'
import { Download as DownloadIcon, FolderPlus } from 'lucide-react'
import type { ExeMode, Release, ReleaseAsset, RepoSummary } from '../../../shared/types'
import { act, bytes, go, toast, useApp } from '../store'
import { Button, Modal, ModalHead, Select } from './bits'

export async function startInstall(repo: RepoSummary, r: Release, asset: ReleaseAsset, action: 'install' | 'save' = 'install', folder?: string, exeMode: ExeMode = 'auto', quiet = false) {
  const id = await act('dl:start', { repo, tag: r.tag, publishedAt: r.publishedAt, asset, action, folder, exeMode })
  if (id && !quiet) toast('info', `${asset.name} is in Downloads.`)
}
export async function addFolder(): Promise<string | null> {
  const f = await act('set:pickFolder', 'Choose a library folder')
  if (!f) return null
  const s = (await act('app:state'))!.settings
  if (!s.libraryFolders.includes(f)) await act('set:update', { libraryFolders: [...s.libraryFolders, f] })
  return f
}

export function InstallDialog({ repo, release, onClose }: { repo: RepoSummary; release: Release | null; onClose: () => void }) {
  return <Modal open={!!release} onClose={onClose} label="Install options">{release && <Body repo={repo} release={release} onClose={onClose} />}</Modal>
}
function Body({ repo, release, onClose }: { repo: RepoSummary; release: Release; onClose: () => void }) {
  const settings = useApp((a) => a.settings)
  const files = release.assets.filter((a) => a.windows)
  const [asset, setAsset] = useState(files[0]?.id)
  const [folder, setFolder] = useState(settings.defaultFolder)
  const [mode, setMode] = useState<ExeMode>('auto')
  const chosen = files.find((a) => a.id === asset)
  return (
    <>
      <ModalHead title={`Install ${repo.name} ${release.tag}`} onClose={onClose} />
      <div className="field"><label>File</label>
        <div className="choices">
          {files.map((a) => (
            <button key={a.id} type="button" className={`choice ${a.id === asset ? 'on' : ''}`} onClick={() => setAsset(a.id)}>
              <span className="mono">{a.name}</span>
              <span className="muted">{bytes(a.size)}{a.arch ? `, ${a.arch}` : ''}{a.id === release.recommendedId ? ', best match for this PC' : ''}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="field"><label>Library folder</label>
        <div className="row"><Select label="Library folder" value={folder} onChange={setFolder} options={settings.libraryFolders.map((f) => ({ value: f, label: f }))} />
          <Button icon={<FolderPlus />} onClick={async () => { const f = await addFolder(); if (f) setFolder(f) }}>Add folder</Button></div>
      </div>
      {chosen?.kind === 'exe' && (
        <div className="field"><label>Treat this EXE as</label>
          <Select label="Treat this EXE as" value={mode} onChange={setMode} options={[{ value: 'auto', label: 'Detect automatically' }, { value: 'portable', label: 'A program that runs as it is' }, { value: 'installer', label: 'An installer' }]} />
        </div>
      )}
      <div className="modal-foot">
        <Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" data-autofocus icon={<DownloadIcon />} disabled={!chosen} onClick={() => { void startInstall(repo, release, chosen!, 'install', folder, mode, true); onClose(); go({ page: 'downloads' }) }}>Install</Button>
      </div>
    </>
  )
}
