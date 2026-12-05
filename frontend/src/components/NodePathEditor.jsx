import { useState } from 'react'

const LINK = 'text-indigo-400 hover:text-indigo-300 underline decoration-dotted underline-offset-4'
const SELECT = 'bg-neutral-900 border border-indigo-500 rounded px-1 py-0.5 text-sm text-white max-w-full'

// Shows where a node lives as "/Reality/Parent/Node" and lets each ancestor be swapped for
// another node at that level from a dropdown (which also moves the node).
//   chain       ancestors of the node, outermost first (array of org obs)
//   getChildren (parentId | null) -> org obs at that level
//   onChange    new chain; deeper levels than the one changed are dropped
export default function NodePathEditor({ realityName, chain, nodeId, nodeName, getChildren, onChange }) {
  // null = nothing open, otherwise the index being edited ('add' = a new level at the end)
  const [openIdx, setOpenIdx] = useState(null)

  const optionsFor = i => getChildren(i === 0 ? null : chain[i - 1].id).filter(n => n.id !== nodeId)
  const deeper = optionsFor(chain.length)

  function pick(i, value) {
    setOpenIdx(null)
    if (value === '') return
    if (value === '__none__') { onChange(chain.slice(0, i)); return }
    const node = optionsFor(i).find(n => String(n.id) === value)
    if (node) onChange([...chain.slice(0, i), node])
  }

  function select(i, current) {
    return (
      <select autoFocus className={SELECT} value={current ?? ''}
        onChange={e => pick(i, e.target.value)} onBlur={() => setOpenIdx(null)}>
        {current === undefined && <option value="">Move into…</option>}
        {optionsFor(i).map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
        {i < chain.length && <option value="__none__">✕ Place directly under previous level</option>}
      </select>
    )
  }

  return (
    <div>
      <label className="text-xs text-neutral-400 mb-1 block">Location</label>
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1 text-sm text-neutral-300 break-words">
        <span>/{realityName}</span>
        {chain.map((node, i) => (
          <span key={node.id} className="flex items-center gap-1">
            <span>/</span>
            {openIdx === i
              ? select(i, node.id)
              : <button type="button" className={LINK} onClick={() => setOpenIdx(i)}>{node.name}</button>}
          </span>
        ))}
        <span className="text-white font-medium">/{nodeName}</span>
        {deeper.length > 0 && (openIdx === 'add'
          ? select(chain.length, undefined)
          : <button type="button" className={LINK + ' px-1'} title="Move inside another item"
              onClick={() => setOpenIdx('add')}>＋</button>)}
      </div>
    </div>
  )
}
