import { useState, useEffect, useRef } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useRealitiesStore } from '../store/realities'
import OrgObPanel from '../components/OrgObPanel'
import OrgBreadcrumb from '../components/OrgBreadcrumb'
import TagPicker from '../components/TagPicker'
import CustomFieldsEditor from '../components/CustomFieldsEditor'
import { useTagsStore } from '../store/tags'
import { getImageUrl } from '../services/api'
import { resizeImage } from '../utils/resizeImage'
import SafeImg from '../components/SafeImg'
import NodePathEditor from '../components/NodePathEditor'
import { INPUT } from '../styles/constants'

export default function OrgLevels() {
  const { id } = useParams()
  const realityId = Number(id)
  const navigate = useNavigate()
  const store = useRealitiesStore()
  const [selectedPath, setSelectedPath] = useState([])
  const [loadingChildren, setLoadingChildren] = useState(false)
  const [editingOrgOb, setEditingOrgOb] = useState(null)
  const [editForm, setEditForm] = useState({
    name: '', description: '', length_m: '', width_m: '', height_m: '', selectedTags: [], customFields: [],
  })
  const [editPhotoFile, setEditPhotoFile] = useState(null)
  const [editPhotoPreview, setEditPhotoPreview] = useState(null)
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState('')
  const photoInputRef = useRef(null)
  const fetchTags = useTagsStore(s => s.fetchTags)

  useEffect(() => { fetchTags().catch(() => {}) }, [])

  useEffect(() => {
    store.clearCache()
    store.fetchReality(realityId).then(() => store.fetchTopLevel(realityId))
  }, [realityId])

  // Build column panels from selectedPath
  const panels = (() => {
    const result = [{
      level: 0, parentOrgOb: null,
      nodes: store.getChildren(realityId, null),
      selectedNode: selectedPath[0] ?? null,
    }]
    for (let i = 0; i < selectedPath.length; i++) {
      result.push({
        level: i + 1,
        parentOrgOb: selectedPath[i],
        nodes: store.getChildren(realityId, selectedPath[i].id),
        selectedNode: selectedPath[i + 1] ?? null,
      })
    }
    return result
  })()

  // Remembers the last-opened child of each parent (key: parent id, or 'root')
  // so re-selecting a higher level restores the deeper levels opened earlier.
  const openedChildRef = useRef({})

  function applyPath(prefix) {
    const memory = openedChildRef.current
    const path = [...prefix]
    for (let i = 0; i < path.length; i++) {
      memory[i === 0 ? 'root' : path[i - 1].id] = path[i]
    }
    let next = memory[path.length ? path[path.length - 1].id : 'root']
    while (next && !path.some(n => n.id === next.id)) {
      path.push(next)
      next = memory[next.id]
    }
    setSelectedPath(path)
  }

  async function selectOrgOb(level, orgOb) {
    applyPath([...selectedPath.slice(0, level), orgOb])
    if (!store.orgObCache[orgOb.id]) {
      setLoadingChildren(true)
      try { await store.fetchOrgOb(orgOb.id) }
      finally { setLoadingChildren(false) }
    }
  }

  function navigateTo(pathIndex) {
    applyPath(pathIndex < 0 ? [] : selectedPath.slice(0, pathIndex + 1))
  }

  async function addOrgOb(panel, { name, description, parentOrgOb }) {
    const parentId = parentOrgOb ? parentOrgOb.id : null
    await store.createOrgOb(realityId, {
      name, description,
      parent_id: parentId,
      order_index: store.getChildren(realityId, parentId).length,
    })
  }

  function openEditModal(orgOb, level) {
    setEditingOrgOb(orgOb)
    setEditForm({
      name: orgOb.name, description: orgOb.description || '',
      length_m: orgOb.length_m ?? '', width_m: orgOb.width_m ?? '', height_m: orgOb.height_m ?? '',
      selectedTags: [...(orgOb.tags || [])],
      // Ancestors of the node (outermost first); editing this moves the node.
      chain: selectedPath.slice(0, level),
      customFields: Object.entries(orgOb.custom_fields || {}).map(([key, value]) => ({ key, value })),
    })
    setEditPhotoFile(null); setEditPhotoPreview(null); setEditError('')
  }

  async function saveEdit() {
    if (!editForm.name.trim()) return
    setEditSaving(true); setEditError('')
    const newParentId = editForm.chain.length ? editForm.chain[editForm.chain.length - 1].id : null
    const moved = newParentId !== (editingOrgOb.parent_id ?? null)
    try {
      let updated = await store.updateOrgOb(editingOrgOb.id, {
        name: editForm.name.trim(),
        description: editForm.description.trim() || null,
        length_m: editForm.length_m === '' ? null : Number(editForm.length_m),
        width_m: editForm.width_m === '' ? null : Number(editForm.width_m),
        height_m: editForm.height_m === '' ? null : Number(editForm.height_m),
        ...(moved ? { parent_id: newParentId } : {}),
        tag_ids: editForm.selectedTags.map(t => t.id),
        custom_fields: Object.fromEntries(
          editForm.customFields.filter(f => f.key.trim()).map(f => [f.key.trim(), f.value])),
      })
      if (editPhotoFile) updated = await store.uploadOrgObImage(editingOrgOb.id, editPhotoFile)
      if (moved) {
        // Reload both levels, then open the node at its new location.
        for (const k of Object.keys(openedChildRef.current)) {
          if (openedChildRef.current[k].id === updated.id) delete openedChildRef.current[k]
        }
        await Promise.all([
          store.fetchTopLevel(realityId),
          editingOrgOb.parent_id != null ? store.fetchOrgOb(editingOrgOb.parent_id) : null,
          newParentId != null ? store.fetchOrgOb(newParentId) : null,
        ])
        applyPath([...editForm.chain, updated])
      } else {
        setSelectedPath(selectedPath.map(n => n.id === updated.id ? updated : n))
        for (const k of Object.keys(openedChildRef.current)) {
          if (openedChildRef.current[k].id === updated.id) openedChildRef.current[k] = updated
        }
      }
      setEditingOrgOb(null)
    } catch (err) {
      setEditError(err.response?.data?.detail || err.message || 'Failed to save')
    } finally { setEditSaving(false) }
  }

  async function reorderPanel(panel, orderedIds) {
    const parentId = panel.parentOrgOb ? panel.parentOrgOb.id : null
    await store.reorderOrgObs(realityId, parentId, orderedIds)
  }

  async function confirmDelete(orgOb) {
    // eslint-disable-next-line no-restricted-globals
    if (!confirm(`Delete "${orgOb.name}" and all its children?`)) return
    await store.deleteOrgOb(orgOb.id, orgOb.parent_id, realityId)
    for (const k of Object.keys(openedChildRef.current)) {
      if (k === String(orgOb.id) || openedChildRef.current[k].id === orgOb.id) delete openedChildRef.current[k]
    }
    const pathIdx = selectedPath.findIndex(n => n.id === orgOb.id)
    if (pathIdx !== -1) setSelectedPath(selectedPath.slice(0, pathIdx))
  }

  if (store.loading && !store.currentReality)
    return <div className="text-center py-20 text-neutral-400">Loading…</div>
  if (store.error)
    return <div className="text-center py-20 text-red-400">{store.error}</div>
  if (!store.currentReality)
    return <div className="text-center py-20 text-neutral-400">Reality not found.</div>

  return (
    <div className="fixed inset-0 bg-neutral-900 text-white flex flex-col z-10">
      <div className="max-w-4xl mx-auto w-full flex flex-col flex-1 min-h-0 px-4">

        {/* Header */}
        <div className="flex flex-col gap-1 pt-4 pb-3 shrink-0">
          <button onClick={() => navigate('/realities')}
            className="self-start text-neutral-400 hover:text-white transition text-sm">
            ← Realities
          </button>
          {store.currentReality && (
            <OrgBreadcrumb
              realityName={store.currentReality.name}
              path={selectedPath}
              onNavigate={navigateTo}
            />
          )}
        </div>

        {/* Panels — only scroll area */}
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 pb-6">
          {panels.map(panel => (
            <OrgObPanel
              key={panel.level}
              panel={panel}
              topLevelLabel={store.currentReality?.name}
              isActive={panel.level === panels.length - 1}
              onSelect={orgOb => selectOrgOb(panel.level, orgOb)}
              onAdd={data => addOrgOb(panel, data)}
              onEdit={orgOb => openEditModal(orgOb, panel.level)}
              onDelete={orgOb => confirmDelete(orgOb)}
              onReorder={orderedIds => reorderPanel(panel, orderedIds)}
            />
          ))}
          {loadingChildren && (
            <div className="rounded-xl border border-neutral-700 bg-neutral-800 p-6 animate-pulse h-24" />
          )}
        </div>
      </div>

      {/* Edit modal */}
      {editingOrgOb && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 px-4 overflow-y-auto py-8"
          onClick={e => { if (e.target === e.currentTarget) setEditingOrgOb(null) }}>
          <div className="bg-neutral-800 rounded-2xl p-6 w-full max-w-md shadow-2xl my-auto">
            <h2 className="text-lg font-semibold mb-4">Edit</h2>

            {/* Photo */}
            <div className="aspect-video bg-neutral-700 rounded-lg flex items-center justify-center mb-4 overflow-hidden relative cursor-pointer group"
              onClick={() => photoInputRef.current?.click()}>
              <SafeImg src={editPhotoPreview || getImageUrl(editingOrgOb.image_path)}
                className="w-full h-full object-cover"
                fallback={<span className="text-neutral-500 text-sm">Add photo</span>} />
              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                <span className="text-white text-sm font-medium">Change photo</span>
              </div>
            </div>
            <input ref={photoInputRef} type="file" accept="image/*" className="hidden"
              onChange={async e => {
                const original = e.target.files?.[0]; e.target.value = ''; if (!original) return
                const f = await resizeImage(original)
                setEditPhotoFile(f); setEditPhotoPreview(URL.createObjectURL(f))
              }} />

            <div className="flex flex-col gap-3">
              <NodePathEditor realityName={store.currentReality?.name || ''}
                chain={editForm.chain} nodeId={editingOrgOb.id} nodeName={editForm.name || editingOrgOb.name}
                getChildren={parentId => store.getChildren(realityId, parentId)}
                onChange={chain => {
                  setEditForm(f => ({...f, chain}))
                  const last = chain[chain.length - 1]
                  if (last && !store.orgObCache[last.id]) store.fetchOrgOb(last.id).catch(() => {})
                }} />
              <input value={editForm.name} onChange={e => setEditForm(f => ({...f, name: e.target.value}))}
                placeholder="Name" maxLength={200} className={INPUT} />
              <textarea value={editForm.description} onChange={e => setEditForm(f => ({...f, description: e.target.value}))}
                placeholder="Description (optional)" rows={3} className={INPUT + " resize-none"} />
              <div className="flex gap-2">
                {[['length_m', 'Length (m)'], ['width_m', 'Width (m)'], ['height_m', 'Height (m)']].map(([key, label]) => (
                  <div key={key} className="flex-1 min-w-0">
                    <label className="text-xs text-neutral-400 mb-1 block">{label}</label>
                    <input type="number" inputMode="decimal" min={0} step="any"
                      value={editForm[key]} onChange={e => setEditForm(f => ({...f, [key]: e.target.value}))}
                      className={INPUT} placeholder="0" />
                  </div>
                ))}
              </div>
              <TagPicker value={editForm.selectedTags}
                onChange={selectedTags => setEditForm(f => ({...f, selectedTags}))} />
              <CustomFieldsEditor value={editForm.customFields}
                onChange={customFields => setEditForm(f => ({...f, customFields}))} />
            </div>

            {editError && <p className="text-red-400 text-sm mt-3">{editError}</p>}
            <div className="flex gap-3 mt-5">
              <button onClick={saveEdit} disabled={!editForm.name.trim() || editSaving}
                className="flex-1 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg disabled:opacity-40">
                {editSaving ? 'Saving…' : 'Save'}
              </button>
              <button onClick={() => setEditingOrgOb(null)}
                className="px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg">Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
