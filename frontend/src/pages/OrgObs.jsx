import { useEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import './OrgObs.css';
import api from '../services/api';
import { makeMesh, makeLine, makeArrow, buildScene, GEO_FACTORIES } from '../three/sceneBuilder';

// Editable columns of org_obs, one row each in the info panel. `readOnly` rows are
// shown but never sent back (identity / hierarchy columns).
const FIELDS = [
  { key: 'id',          label: 'id',          readOnly: true },
  { key: 'reality_id',  label: 'reality_id',  readOnly: true },
  { key: 'parent_id',   label: 'parent_id',   readOnly: true },
  { key: 'name',        label: 'name' },
  { key: 'description', label: 'description', multiline: true },
  { key: 'shape',       label: 'shape' },
  { key: 'color',       label: 'color' },
  { key: 'x',           label: 'x',           number: true },
  { key: 'y',           label: 'y',           number: true },
  { key: 'z',           label: 'z',           number: true },
  { key: 'length_m',    label: 'length_m',    number: true },
  { key: 'width_m',     label: 'width_m',     number: true },
  { key: 'height_m',    label: 'height_m',    number: true },
];

// Rows with no saved x/y/z get a starting layout (display-only; nothing is written
// until the user saves coordinates): each reality sits at its own x (+GAP per reality,
// in id order), each lower hierarchy level is GAP lower in y, and siblings on the same
// level of a reality are spread along z by GAP.
const GAP = 3;

function autoPositions(nodeMap) {
  const obs = Object.values(nodeMap).sort((a, b) => a.id - b.id);
  const realityIdx = {};
  [...new Set(obs.map(o => o.reality_id))].sort((a, b) => a - b)
    .forEach((rid, i) => { realityIdx[rid] = i; });

  const depthOf = (ob) => {
    let d = 0, cur = ob;
    while (cur && cur.parent_id != null && d <= obs.length) {
      cur = nodeMap[cur.parent_id];
      d += 1;
    }
    return d;
  };

  const seen = {};
  const out = {};
  for (const ob of obs) {
    const depth = depthOf(ob);
    const slot = `${ob.reality_id}:${depth}`;
    const n = seen[slot] ?? 0;
    seen[slot] = n + 1;
    out[ob.id] = { x: realityIdx[ob.reality_id] * GAP, y: -depth * GAP, z: n * GAP };
  }
  return out;
}

function toSceneObj(ob, autoPos) {
  const unplaced = ob.x == null && ob.y == null && ob.z == null;
  const pos = unplaced ? autoPos : { x: ob.x ?? 0, y: ob.y ?? 0, z: ob.z ?? 0 };
  return {
    id: ob.id,
    shape: ob.shape || 'sphere',
    title: ob.name,
    description: ob.description || '',
    color: ob.color || '#4488ff',
    ...pos,
  };
}

const EMPTY_ADD = {
  reality_id: '', shape: 'sphere', name: '', description: '', x: '', y: '', z: '', color: '#4488ff',
};

const show = (v) => (v === null || v === undefined ? '' : String(v));

// ── Component ──────────────────────────────────────────────────────────────

function OrgObs() {
  const mountRef        = useRef(null);
  const infoPanelRef    = useRef(null);
  const selectedMeshRef = useRef(null);
  const dismissRef      = useRef(null);
  const strafeBarRef    = useRef(null);
  const strafeThumbRef  = useRef(null);
  const snapOrthoRef    = useRef(null);

  // Three.js scene bridges
  const sceneRef          = useRef(null);
  const interactablesRef  = useRef([]);
  const objectMeshesRef   = useRef({});  // id → mesh
  const linesGroupRef     = useRef(null);

  // Link-mode bridge (readable inside Three.js closure without re-creating handlers)
  const linkingFromRef    = useRef(null); // { id, mesh } | null
  const createRelationRef = useRef(null);

  const [infoPanel, setInfoPanel]       = useState(null);
  const [hintsVisible, setHintsVisible] = useState(true);
  const [strafeMode, setStrafeMode]     = useState('hor');
  const strafeModeRef                   = useRef('hor');

  // org_obs rows by id (source of truth for the info panel), plus edit-mode state.
  const [nodes, setNodes]               = useState({});
  const nodesRef                        = useRef({});
  const [addMenuOpen, setAddMenuOpen]   = useState(false);
  const [realities, setRealities]       = useState([]);
  const [addForm, setAddForm]           = useState(EMPTY_ADD);
  const [addError, setAddError]         = useState('');
  const linksRef                        = useRef([]);   // many-to-many links {id, source_id, target_id}
  const [links, setLinks]               = useState([]);
  const [editing, setEditing]           = useState(false);
  const [form, setForm]                 = useState({});
  const [saving, setSaving]             = useState(false);
  const [saveError, setSaveError]       = useState('');

  const [linkingFrom, setLinkingFrom]   = useState(null); // { id, title } — for UI only

  useEffect(() => { strafeModeRef.current = strafeMode; }, [strafeMode]);

  const dismiss = useCallback(() => {
    setInfoPanel(null);
    setEditing(false);
    setSaveError('');
    selectedMeshRef.current = null;
  }, []);

  useEffect(() => { dismissRef.current = dismiss; }, [dismiss]);

  // Many-to-many links: a plain straight line. Hierarchy (parent_id): a line with an
  // arrowhead at the child, so the parent points to the child.
  const redrawLines = useCallback(() => {
    const group = linesGroupRef.current;
    if (!group) return;
    group.clear();
    for (const l of linksRef.current) {
      const a = objectMeshesRef.current[l.source_id];
      const b = objectMeshesRef.current[l.target_id];
      if (a && b) group.add(makeLine(a.position, b.position));
    }
    for (const ob of Object.values(nodesRef.current)) {
      const child = objectMeshesRef.current[ob.id];
      const parent = ob.parent_id != null ? objectMeshesRef.current[ob.parent_id] : null;
      if (!child || !parent) continue;
      group.add(makeLine(parent.position, child.position));
      const arrow = makeArrow(parent.position, child.position);
      if (arrow) group.add(arrow);
    }
  }, []);

  const setAllLinks = useCallback((next) => {
    linksRef.current = next;
    setLinks(next);
  }, []);

  // Apply a saved org_obs row to its mesh (position, colour, shape, title) and the line set.
  const applyNode = useCallback((ob) => {
    nodesRef.current = { ...nodesRef.current, [ob.id]: ob };
    setNodes(nodesRef.current);
    const mesh = objectMeshesRef.current[ob.id];
    if (mesh) {
      const scene = toSceneObj(ob, null);
      const unplaced = ob.x == null && ob.y == null && ob.z == null;
      if (!unplaced) mesh.position.set(scene.x, scene.y, scene.z);
      mesh.material.color.set(scene.color);
      if (mesh.userData.type !== scene.shape) {
        mesh.geometry.dispose();
        mesh.geometry = (GEO_FACTORIES[scene.shape] || GEO_FACTORIES.sphere)();
        mesh.userData.type = scene.shape;
      }
      mesh.userData.customTitle = scene.title;
      mesh.userData.customDescription = scene.description;
    }
    redrawLines();
  }, [redrawLines]);

  // ── Link two objects ──────────────────────────────────────────────────────
  // mode "link":   many-to-many link (org_ob_links), drawn as a straight line.
  // mode "child":  hierarchy — the selected object is the parent; the tapped one becomes its child.
  const createRelationship = useCallback(async (fromId, toId, mode) => {
    try {
      if (mode === 'child') {
        const { data } = await api.put(`/api/org-obs/${toId}`, { parent_id: fromId });
        applyNode(data.org_ob);
      } else {
        const { data } = await api.post('/api/org-obs/links', { source_id: fromId, target_id: toId });
        setAllLinks([...linksRef.current, data.link]);
        redrawLines();
      }
    } catch (err) {
      console.error('Failed to link objects:', err);
      window.alert(err.response?.data?.detail || 'Could not link these objects');
    }
  }, [applyNode, redrawLines, setAllLinks]);

  const removeLink = useCallback(async (linkId) => {
    try {
      await api.delete(`/api/org-obs/links/${linkId}`);
      setAllLinks(linksRef.current.filter(l => l.id !== linkId));
      redrawLines();
    } catch (err) {
      setSaveError(err.response?.data?.detail || 'Could not remove link');
    }
  }, [redrawLines, setAllLinks]);

  const startLinking = useCallback((ob, mode) => {
    const mesh = selectedMeshRef.current;
    if (!mesh) return;
    linkingFromRef.current = { id: ob.id, mesh, mode };
    setLinkingFrom({ id: ob.id, title: ob.name, mode });
    dismiss();
  }, [dismiss]);

  useEffect(() => { createRelationRef.current = createRelationship; }, [createRelationship]);

  // ── Add object (creates an org_ob in the chosen reality) ─────────────────
  const openAddMenu = useCallback(async () => {
    setAddError('');
    setAddMenuOpen(true);
    try {
      const { data } = await api.get('/api/realities');
      setRealities(data.realities || []);
    } catch (err) {
      setAddError('Could not load realities');
    }
  }, []);

  const handleAddChange = useCallback((e) => {
    const { name, value } = e.target;
    setAddForm(f => ({ ...f, [name]: value }));
  }, []);

  const handleAddObject = useCallback(async (e) => {
    e.preventDefault();
    if (!addForm.reality_id) { setAddError('Reality is required'); return; }
    if (!addForm.name.trim()) { setAddError('Name is required'); return; }
    const body = {
      name: addForm.name.trim(),
      description: addForm.description,
      shape: addForm.shape,
      color: addForm.color,
    };
    for (const k of ['x', 'y', 'z']) {
      if (addForm[k].trim() === '') { body[k] = null; continue; }
      const n = Number(addForm[k]);
      if (Number.isNaN(n)) { setAddError(`${k} must be a number`); return; }
      body[k] = n;
    }
    try {
      const { data } = await api.post(`/api/realities/${addForm.reality_id}/org-obs`, body);
      const ob = data.org_ob;
      const nextNodes = { ...nodesRef.current, [ob.id]: ob };
      const mesh = makeMesh(toSceneObj(ob, autoPositions(nextNodes)[ob.id]));
      sceneRef.current?.add(mesh);
      interactablesRef.current.push(mesh);
      objectMeshesRef.current[ob.id] = mesh;
      nodesRef.current = nextNodes;
      setNodes(nextNodes);
      setAddMenuOpen(false);
      setAddForm(f => ({ ...EMPTY_ADD, reality_id: f.reality_id }));
    } catch (err) {
      setAddError(err.response?.data?.detail || err.message || 'Could not add object');
    }
  }, [addForm]);

  // ── Edit / save ──────────────────────────────────────────────────────────
  const startEdit = useCallback((ob) => {
    const f = {};
    for (const { key } of FIELDS) f[key] = show(ob[key]);
    setForm(f);
    setSaveError('');
    setEditing(true);
  }, []);

  const handleFormChange = useCallback((e) => {
    const { name, value } = e.target;
    setForm(f => ({ ...f, [name]: value }));
  }, []);

  const handleSave = useCallback(async (id) => {
    const body = {};
    for (const f of FIELDS) {
      if (f.readOnly) continue;
      const raw = form[f.key] ?? '';
      if (f.number) {
        if (raw.trim() === '') { body[f.key] = null; continue; }
        const n = Number(raw);
        if (Number.isNaN(n)) { setSaveError(`${f.label} must be a number`); return; }
        body[f.key] = n;
      } else {
        body[f.key] = raw;
      }
    }
    if (!body.name?.trim()) { setSaveError('name is required'); return; }
    setSaving(true);
    setSaveError('');
    try {
      const { data } = await api.put(`/api/org-obs/${id}`, body);
      applyNode(data.org_ob);
      setEditing(false);
    } catch (err) {
      setSaveError(err.response?.data?.detail || err.message || 'Save failed');
    } finally {
      setSaving(false);
    }
  }, [form, applyNode]);

  // ── Three.js main effect ─────────────────────────────────────────────────
  useEffect(() => {
    const mount = mountRef.current;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    mount.appendChild(renderer.domElement);

    const camera = new THREE.PerspectiveCamera(70, mount.clientWidth / mount.clientHeight, 0.1, 200);
    camera.position.set(0, 0, 12);

    const scene = buildScene();
    sceneRef.current = scene;

    const linesGroup = new THREE.Group();
    scene.add(linesGroup);
    linesGroupRef.current = linesGroup;

    // Load every org_obs row from the API
    (async () => {
      try {
        const { data } = await api.get('/api/org-obs');
        const rows = data.org_obs;
        const byId = {};
        rows.forEach((ob) => { byId[ob.id] = ob; });
        const auto = autoPositions(byId);
        rows.forEach((ob) => {
          const mesh = makeMesh(toSceneObj(ob, auto[ob.id]));
          scene.add(mesh);
          interactablesRef.current.push(mesh);
          objectMeshesRef.current[ob.id] = mesh;
        });
        nodesRef.current = byId;
        setNodes(byId);
        try {
          const res = await api.get('/api/org-obs/links');
          setAllLinks(res.data.links || []);
        } catch (err) {
          console.error('Failed to load org_ob links:', err);
        }
        redrawLines();
      } catch (err) {
        console.error('Failed to load org_obs:', err);
      }
    })();

    // ── Camera orientation ─────────────────────────────────────────────────
    let yaw = 0, pitch = 0;
    const applyOrientation = () => {
      camera.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    };
    applyOrientation();

    // ── Fly-to state ───────────────────────────────────────────────────────
    let flyTarget   = null;
    let flyProgress = 0;
    const flyStartPos  = new THREE.Vector3();
    const flyStartQuat = new THREE.Quaternion();

    const startFly = (mesh) => {
      flyStartPos.copy(camera.position);
      flyStartQuat.copy(camera.quaternion);
      const objPos = mesh.position.clone();
      const bbox = new THREE.Box3().setFromObject(mesh);
      const size = new THREE.Vector3();
      bbox.getSize(size);
      const halfSize = Math.max(size.x, size.y, size.z) / 2;
      const fovY = THREE.MathUtils.degToRad(camera.fov);
      const fovX = 2 * Math.atan(Math.tan(fovY / 2) * camera.aspect);
      const stopDist = (halfSize / Math.tan(fovX / 2)) * 1.3;
      const dir = camera.position.clone().sub(objPos).normalize();
      flyTarget   = { pos: objPos.clone().addScaledVector(dir, stopDist), lookAt: objPos };
      flyProgress = 0;
    };

    // ── Snap-to-ortho ──────────────────────────────────────────────────────
    const SNAP_DIST = 15;
    snapOrthoRef.current = (view) => {
      const configs = {
        front: { pos: new THREE.Vector3(0, 0, SNAP_DIST),  lookAt: new THREE.Vector3(0, 0, 0) },
        top:   { pos: new THREE.Vector3(0, SNAP_DIST, 0),  lookAt: new THREE.Vector3(0, 0, 0), up: new THREE.Vector3(0, 0, -1) },
        side:  { pos: new THREE.Vector3(-SNAP_DIST, 0, 0), lookAt: new THREE.Vector3(0, 0, 0) },
      };
      const cfg = configs[view];
      if (!cfg) return;
      flyStartPos.copy(camera.position);
      flyStartQuat.copy(camera.quaternion);
      flyTarget   = { pos: cfg.pos, lookAt: cfg.lookAt, up: cfg.up };
      flyProgress = 0;
    };

    // ── Highlight ──────────────────────────────────────────────────────────
    let highlighted = null;
    const setHighlight = (mesh, on) => {
      if (!mesh) return;
      mesh.material.emissive.set(on ? 0x444444 : 0x000000);
    };

    // ── Raycaster ──────────────────────────────────────────────────────────
    const raycaster = new THREE.Raycaster();
    const toNDC = (cx, cy) => {
      const rect = mount.getBoundingClientRect();
      return new THREE.Vector2(
        ((cx - rect.left) / rect.width)  * 2 - 1,
        -((cy - rect.top)  / rect.height) * 2 + 1
      );
    };

    const handleTap = (cx, cy, isDouble) => {
      const ndc = toNDC(cx, cy);
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(interactablesRef.current);

      if (hits.length === 0) {
        if (linkingFromRef.current) {
          linkingFromRef.current = null;
          setLinkingFrom(null);
        }
        setHighlight(highlighted, false);
        highlighted = null;
        selectedMeshRef.current = null;
        dismissRef.current?.();
        return;
      }

      const mesh = hits[0].object;

      // Link mode: connect this object to the pending one
      if (linkingFromRef.current) {
        const { id: fromId, mode } = linkingFromRef.current;
        const toId = mesh.userData.id;
        if (fromId !== toId) {
          createRelationRef.current?.(fromId, toId, mode);
        }
        linkingFromRef.current = null;
        setLinkingFrom(null);
        setHighlight(highlighted, false);
        highlighted = null;
        selectedMeshRef.current = null;
        dismissRef.current?.();
        return;
      }

      setHighlight(highlighted, false);
      highlighted = mesh;
      setHighlight(highlighted, true);
      selectedMeshRef.current = mesh;

      setEditing(false);
      setSaveError('');
      setInfoPanel({ id: mesh.userData.id });

      if (isDouble) startFly(mesh);
    };

    // ── Touch handling ─────────────────────────────────────────────────────
    let activeTouches = {};
    const LOOK_SPEED = 0.003;
    const MOVE_SPEED = 0.018;
    let lastSingleX = null, lastSingleY = null;
    let lastPinchDist = null;

    let tapStart    = null;
    let lastTapTime = 0;
    let lastTapPos  = null;
    const TAP_MAX_MOVE  = 12;
    const TAP_MAX_MS    = 250;
    const DOUBLE_TAP_MS = 400;

    const dist2D = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

    const onTouchStart = (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        activeTouches[t.identifier] = { clientX: t.clientX, clientY: t.clientY };
      }
      const ids = Object.keys(activeTouches);
      if (ids.length === 1) {
        const t = activeTouches[ids[0]];
        tapStart    = { x: t.clientX, y: t.clientY, time: Date.now(), id: ids[0] };
        lastSingleX = t.clientX;
        lastSingleY = t.clientY;
        lastPinchDist = null;
      } else if (ids.length >= 2) {
        tapStart = null; lastSingleX = null; lastSingleY = null;
        const [a, b] = ids;
        lastPinchDist = dist2D(
          activeTouches[a].clientX, activeTouches[a].clientY,
          activeTouches[b].clientX, activeTouches[b].clientY
        );
      }
    };

    const onTouchMove = (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        activeTouches[t.identifier] = { clientX: t.clientX, clientY: t.clientY };
      }
      const ids = Object.keys(activeTouches);
      if (ids.length === 1) {
        const cx = activeTouches[ids[0]].clientX;
        const cy = activeTouches[ids[0]].clientY;
        if (tapStart && dist2D(cx, cy, tapStart.x, tapStart.y) > TAP_MAX_MOVE) tapStart = null;
        if (lastSingleX !== null) {
          yaw   -= (cx - lastSingleX) * LOOK_SPEED;
          pitch -= (cy - lastSingleY) * LOOK_SPEED;
          pitch  = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch));
          applyOrientation();
        }
        lastSingleX = cx; lastSingleY = cy;
      } else if (ids.length >= 2) {
        tapStart = null;
        const [a, b] = ids;
        const d = dist2D(
          activeTouches[a].clientX, activeTouches[a].clientY,
          activeTouches[b].clientX, activeTouches[b].clientY
        );
        if (lastPinchDist !== null) {
          const delta   = d - lastPinchDist;
          const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
          camera.position.addScaledVector(forward, delta * MOVE_SPEED);
        }
        lastPinchDist = d; lastSingleX = null; lastSingleY = null;
      }
    };

    const onTouchEnd = (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (tapStart && tapStart.id === String(t.identifier)) {
          const elapsed = Date.now() - tapStart.time;
          const moved   = dist2D(t.clientX, t.clientY, tapStart.x, tapStart.y);
          if (elapsed < TAP_MAX_MS && moved < TAP_MAX_MOVE) {
            const now      = Date.now();
            const isDouble = lastTapPos &&
              now - lastTapTime < DOUBLE_TAP_MS &&
              dist2D(t.clientX, t.clientY, lastTapPos.x, lastTapPos.y) < 40;
            handleTap(t.clientX, t.clientY, !!isDouble);
            lastTapTime = now;
            lastTapPos  = { x: t.clientX, y: t.clientY };
          }
          tapStart = null;
        }
        delete activeTouches[t.identifier];
      }
      const ids = Object.keys(activeTouches);
      lastPinchDist = null;
      if (ids.length === 1) {
        lastSingleX = activeTouches[ids[0]].clientX;
        lastSingleY = activeTouches[ids[0]].clientY;
      } else { lastSingleX = null; lastSingleY = null; }
    };

    // Desktop
    let clickDebounce = null;
    const onMouseClick = (e) => {
      clearTimeout(clickDebounce);
      clickDebounce = setTimeout(() => handleTap(e.clientX, e.clientY, false), 180);
    };
    const onDblClick = (e) => {
      clearTimeout(clickDebounce);
      handleTap(e.clientX, e.clientY, true);
    };

    mount.addEventListener('touchstart',  onTouchStart, { passive: false });
    mount.addEventListener('touchmove',   onTouchMove,  { passive: false });
    mount.addEventListener('touchend',    onTouchEnd,   { passive: false });
    mount.addEventListener('touchcancel', onTouchEnd,   { passive: false });
    mount.addEventListener('click',       onMouseClick);
    mount.addEventListener('dblclick',    onDblClick);

    // ── Strafe bar ─────────────────────────────────────────────────────────
    const STRAFE_SPEED = 0.022;
    let strafeActiveId  = null;
    let strafeLastX     = null;
    const thumbEl  = () => strafeThumbRef.current;
    const THUMB_MAX = 90;

    const setThumbX = (px, animated) => {
      const el = thumbEl();
      if (!el) return;
      el.style.transition = animated ? 'transform 0.25s ease-out' : 'none';
      el.style.transform  = `translateX(${Math.max(-THUMB_MAX, Math.min(THUMB_MAX, px))}px)`;
    };

    let thumbOffset = 0;

    const onStrafeStart = (e) => {
      if (e.target.closest('button')) return;
      e.stopPropagation(); e.preventDefault();
      const t = e.changedTouches[0];
      strafeActiveId = t.identifier;
      strafeLastX    = t.clientX;
      thumbOffset    = 0;
      setThumbX(0, false);
    };

    const onStrafeMove = (e) => {
      if (strafeActiveId === null) return;
      e.stopPropagation(); e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.identifier !== strafeActiveId) continue;
        const dx = t.clientX - strafeLastX;
        strafeLastX = t.clientX;
        thumbOffset += dx;
        setThumbX(thumbOffset, false);
        if (strafeModeRef.current === 'hor') {
          const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
          camera.position.addScaledVector(right, dx * STRAFE_SPEED);
        } else {
          camera.position.y += dx * STRAFE_SPEED;
        }
      }
    };

    const onStrafeEnd = (e) => {
      if (strafeActiveId === null) return;
      e.stopPropagation(); e.preventDefault();
      strafeActiveId = null;
      strafeLastX    = null;
      thumbOffset    = 0;
      setThumbX(0, true);
    };

    const strafeBar = strafeBarRef.current;
    if (strafeBar) {
      strafeBar.addEventListener('touchstart',  onStrafeStart, { passive: false });
      strafeBar.addEventListener('touchmove',   onStrafeMove,  { passive: false });
      strafeBar.addEventListener('touchend',    onStrafeEnd,   { passive: false });
      strafeBar.addEventListener('touchcancel', onStrafeEnd,   { passive: false });
    }

    let strafeMouseDown = false;
    let strafeMouseLastX = null;
    const onStrafeMouseDown = (e) => {
      if (e.target.closest('button')) return;
      strafeMouseDown  = true;
      strafeMouseLastX = e.clientX;
      thumbOffset      = 0;
    };
    const onStrafeMouseMove = (e) => {
      if (!strafeMouseDown) return;
      const dx = e.clientX - strafeMouseLastX;
      strafeMouseLastX = e.clientX;
      thumbOffset += dx;
      setThumbX(thumbOffset, false);
      if (strafeModeRef.current === 'hor') {
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        camera.position.addScaledVector(right, dx * STRAFE_SPEED);
      } else {
        camera.position.y += dx * STRAFE_SPEED;
      }
    };
    const onStrafeMouseUp = () => {
      strafeMouseDown = false;
      thumbOffset = 0;
      setThumbX(0, true);
    };
    if (strafeBar) {
      strafeBar.addEventListener('mousedown', onStrafeMouseDown);
    }
    window.addEventListener('mousemove', onStrafeMouseMove);
    window.addEventListener('mouseup',   onStrafeMouseUp);

    const onResize = () => {
      camera.aspect = mount.clientWidth / mount.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    window.addEventListener('resize', onResize);

    // ── Info-panel position (updated each frame) ───────────────────────────
    const tmpV = new THREE.Vector3();
    const updatePanelPosition = () => {
      const panel = infoPanelRef.current;
      const mesh  = selectedMeshRef.current;
      if (!panel || !mesh) return;

      tmpV.copy(mesh.position);
      tmpV.project(camera);

      if (tmpV.z > 1) { panel.style.display = 'none'; return; }
      panel.style.display = '';

      const w  = mount.clientWidth;
      const h  = mount.clientHeight;
      const sx = ( tmpV.x * 0.5 + 0.5) * w;
      const sy = (-tmpV.y * 0.5 + 0.5) * h;
      const pw = panel.offsetWidth  || 220;
      const ph = panel.offsetHeight || 100;
      const GAP = 14;

      let left = Math.max(8, Math.min(w - pw - 8, sx - pw / 2));
      let top  = sy - ph - GAP;
      if (top < 8) top = sy + GAP;

      panel.style.left = `${left}px`;
      panel.style.top  = `${top}px`;
    };

    // ── Fly-to ─────────────────────────────────────────────────────────────
    const flyTargetQuat = new THREE.Quaternion();
    const flyM          = new THREE.Matrix4();

    const animate = () => {
      animId = requestAnimationFrame(animate);

      if (flyTarget) {
        flyProgress = Math.min(flyProgress + 0.04, 1);
        const t = 1 - Math.pow(1 - flyProgress, 3);
        camera.position.lerpVectors(flyStartPos, flyTarget.pos, t);
        flyM.lookAt(flyTarget.pos, flyTarget.lookAt, flyTarget.up ?? camera.up);
        flyTargetQuat.setFromRotationMatrix(flyM);
        camera.quaternion.slerpQuaternions(flyStartQuat, flyTargetQuat, t);
        if (flyProgress >= 1) {
          const euler = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
          yaw = euler.y; pitch = euler.x;
          flyTarget = null;
        }
      }

      renderer.render(scene, camera);
      updatePanelPosition();
    };

    let animId;
    animate();

    return () => {
      cancelAnimationFrame(animId);
      clearTimeout(clickDebounce);
      window.removeEventListener('resize',    onResize);
      window.removeEventListener('mousemove', onStrafeMouseMove);
      window.removeEventListener('mouseup',   onStrafeMouseUp);
      mount.removeEventListener('touchstart',  onTouchStart);
      mount.removeEventListener('touchmove',   onTouchMove);
      mount.removeEventListener('touchend',    onTouchEnd);
      mount.removeEventListener('touchcancel', onTouchEnd);
      mount.removeEventListener('click',       onMouseClick);
      mount.removeEventListener('dblclick',    onDblClick);
      if (strafeBar) {
        strafeBar.removeEventListener('touchstart',  onStrafeStart);
        strafeBar.removeEventListener('touchmove',   onStrafeMove);
        strafeBar.removeEventListener('touchend',    onStrafeEnd);
        strafeBar.removeEventListener('touchcancel', onStrafeEnd);
        strafeBar.removeEventListener('mousedown',   onStrafeMouseDown);
      }
      if (mount.contains(renderer.domElement)) mount.removeChild(renderer.domElement);
      renderer.dispose();
    };
  }, []);

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="explorer-wrapper">

      <div className="canvas-area">
        <div ref={mountRef} className="canvas-mount" />

        <h1 className="explorer-title" onClick={openAddMenu}>
          OrgObs
        </h1>

        {hintsVisible && (
          <div className="hint">
            <span>1 finger = look</span>
            <span>spread = forward</span>
            <span>pinch = back</span>
            <span>tap = info</span>
            <span>double tap = focus</span>
          </div>
        )}

        {/* Snap-to-ortho panel */}
        <div className="snap-panel">
          <span className="snap-label">Snap to</span>
          <button
            className="snap-btn"
            title="Front view — facing along Z axis"
            onClick={() => snapOrthoRef.current?.('front')}
          >
            <span className="snap-axis">Z</span>
            <span className="snap-view">front</span>
          </button>
          <button
            className="snap-btn"
            title="Top view — facing down Y axis"
            onClick={() => snapOrthoRef.current?.('top')}
          >
            <span className="snap-axis">Y</span>
            <span className="snap-view">top</span>
          </button>
          <button
            className="snap-btn"
            title="Side view — facing along X axis"
            onClick={() => snapOrthoRef.current?.('side')}
          >
            <span className="snap-axis">X</span>
            <span className="snap-view">side</span>
          </button>
        </div>

        {/* Link-mode banner */}
        {linkingFrom && (
          <div className="link-banner">
            {linkingFrom.mode === 'child'
              ? <>Tap the object that should be a child of <strong>{linkingFrom.title}</strong></>
              : <>Tap an object to link with <strong>{linkingFrom.title}</strong></>}
            <button
              className="link-cancel"
              onClick={() => {
                linkingFromRef.current = null;
                setLinkingFrom(null);
              }}
            >
              Cancel
            </button>
          </div>
        )}

        {infoPanel && nodes[infoPanel.id] && (() => {
          const ob = nodes[infoPanel.id];
          return (
            <div className="info-panel" ref={infoPanelRef}>
              <button className="info-close" onClick={dismiss}>✕</button>
              <h2 className="info-title">{ob.name}</h2>

              <div className="info-fields">
                {FIELDS.map(f => (
                  <div className="info-row" key={f.key}>
                    <label className="info-key" htmlFor={`f-${f.key}`}>{f.label}</label>
                    {editing && !f.readOnly ? (
                      f.multiline ? (
                        <textarea id={`f-${f.key}`} className="info-input" name={f.key} rows={3}
                          value={form[f.key] ?? ''} onChange={handleFormChange} />
                      ) : (
                        <input id={`f-${f.key}`} className="info-input" name={f.key}
                          type="text" inputMode={f.number ? 'decimal' : undefined}
                          value={form[f.key] ?? ''} onChange={handleFormChange} />
                      )
                    ) : (
                      <span className="info-val">{show(ob[f.key]) || '—'}</span>
                    )}
                  </div>
                ))}
              </div>

              {(() => {
                const mine = links.filter(l => l.source_id === ob.id || l.target_id === ob.id);
                if (!mine.length) return null;
                return (
                  <div className="info-row info-links">
                    <span className="info-key">links</span>
                    <span className="info-val">
                      {mine.map(l => {
                        const other = nodes[l.source_id === ob.id ? l.target_id : l.source_id];
                        return (
                          <span className="info-chip" key={l.id}>
                            {other?.name ?? '?'}
                            {editing && (
                              <button className="info-chip-x" onClick={() => removeLink(l.id)}>✕</button>
                            )}
                          </span>
                        );
                      })}
                    </span>
                  </div>
                );
              })()}

              {saveError && <p className="info-error">{saveError}</p>}

              {editing ? (
                <>
                  <button className="info-link-btn" onClick={() => startLinking(ob, 'link')}>
                    Link ⟶
                  </button>
                  <button className="info-link-btn" onClick={() => startLinking(ob, 'child')}>
                    Set child ⟶
                  </button>
                  <button className="info-link-btn info-save-btn" disabled={saving}
                    onClick={() => handleSave(ob.id)}>
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                </>
              ) : (
                <button className="info-link-btn" onClick={() => startEdit(ob)}>
                  Edit
                </button>
              )}
            </div>
          );
        })()}
      </div>

      {/* Add-object modal */}
      {addMenuOpen && (
        <div className="add-overlay" onClick={() => setAddMenuOpen(false)}>
          <div className="add-modal" onClick={e => e.stopPropagation()}>
            <button className="add-modal-close" onClick={() => setAddMenuOpen(false)}>✕</button>
            <h2 className="add-modal-heading">Add Object</h2>
            <form className="add-modal-form" onSubmit={handleAddObject}>
              <label className="add-field">
                <span>Reality *</span>
                <select name="reality_id" value={addForm.reality_id} onChange={handleAddChange} required>
                  <option value="">Select a reality…</option>
                  {realities.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </label>
              <label className="add-field">
                <span>Shape</span>
                <select name="shape" value={addForm.shape} onChange={handleAddChange}>
                  <option value="sphere">Sphere</option>
                  <option value="cube">Cube</option>
                  <option value="tetrahedron">Tetrahedron</option>
                </select>
              </label>
              <label className="add-field">
                <span>Name *</span>
                <input type="text" name="name" value={addForm.name} onChange={handleAddChange} placeholder="My Object" required />
              </label>
              <label className="add-field">
                <span>Description</span>
                <textarea name="description" value={addForm.description} onChange={handleAddChange} rows={3} />
              </label>
              <div className="add-field-row">
                {['x', 'y', 'z'].map(k => (
                  <label className="add-field" key={k}>
                    <span>{k.toUpperCase()}</span>
                    <input type="number" name={k} value={addForm[k]} onChange={handleAddChange} step="0.5" />
                  </label>
                ))}
              </div>
              <label className="add-field add-field--color">
                <span>Color</span>
                <input type="color" name="color" value={addForm.color} onChange={handleAddChange} />
              </label>
              {addError && <p className="info-error">{addError}</p>}
              <button type="submit" className="add-submit">Add to Scene</button>
            </form>
          </div>
        </div>
      )}

      {/* Strafe bar */}
      <div className="strafe-bar" ref={strafeBarRef}>
        <button
          className="bar-btn bar-btn--left"
          onClick={() => setHintsVisible(v => !v)}
        >
          {hintsVisible ? 'hints ✕' : 'hints'}
        </button>

        <div className="strafe-track">
          <div className="strafe-thumb" ref={strafeThumbRef} />
        </div>

        <button
          className="bar-btn bar-btn--right"
          onClick={() => setStrafeMode(m => m === 'hor' ? 'vert' : 'hor')}
        >
          {strafeMode}
        </button>
      </div>

    </div>
  );
}

export default OrgObs;
