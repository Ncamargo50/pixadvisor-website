// PIX Muestreo - Main Application

// XSS protection — escape user-supplied strings before innerHTML insertion
function escH(str) {
  if (str == null) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
// XSS protection — escape for JS string context inside onclick handlers
function escJS(str) {
  if (str == null) return '';
  return String(str).replace(/\\/g,'\\\\').replace(/'/g,"\\'").replace(/"/g,'\\"').replace(/</g,'\\x3c').replace(/>/g,'\\x3e');
}

// Field-friendly modal system — large touch targets, readable in sunlight
const pixModal = {
  // Promise-based input modal (replaces prompt())
  input(title, fields = [{ name: 'value', label: '', placeholder: '', type: 'text' }]) {
    return new Promise(resolve => {
      const id = 'pixModalInput';
      let existing = document.getElementById(id);
      if (existing) existing.remove();

      const fieldsHTML = fields.map(f => `
        <label style="display:block;margin-bottom:12px;">
          <span style="font-size:14px;color:var(--text-muted);display:block;margin-bottom:4px">${escH(f.label)}</span>
          <input name="${escH(f.name)}" type="${f.type || 'text'}" placeholder="${escH(f.placeholder || '')}"
            style="width:100%;padding:14px 16px;font-size:18px;border-radius:12px;border:2px solid rgba(127,214,51,0.3);background:var(--dark-3);color:var(--text);outline:none;box-sizing:border-box"
            ${f.required ? 'required' : ''}>
        </label>`).join('');

      const el = document.createElement('div');
      el.id = id;
      el.className = 'modal-overlay active';
      el.innerHTML = `<div class="modal-sheet" style="padding:24px">
        <h3 style="margin:0 0 16px;font-size:20px;color:var(--text)">${escH(title)}</h3>
        <form id="pixModalForm">${fieldsHTML}
          <div style="display:flex;gap:12px;margin-top:20px">
            <button type="button" class="action-btn secondary" style="flex:1;padding:16px;font-size:16px;border-radius:12px" id="pixModalCancel">Cancelar</button>
            <button type="submit" class="action-btn primary" style="flex:1;padding:16px;font-size:16px;border-radius:12px">Aceptar</button>
          </div>
        </form>
      </div>`;
      document.body.appendChild(el);

      const form = document.getElementById('pixModalForm');
      const firstInput = form.querySelector('input');
      if (firstInput) setTimeout(() => firstInput.focus(), 100);

      document.getElementById('pixModalCancel').onclick = () => { el.remove(); resolve(null); };
      form.onsubmit = (e) => {
        e.preventDefault();
        const result = {};
        fields.forEach(f => { result[f.name] = form.querySelector(`[name="${f.name}"]`).value; });
        el.remove();
        resolve(fields.length === 1 ? result[fields[0].name] : result);
      };
    });
  },

  // Promise-based confirm modal (replaces confirm())
  confirm(title, message, { confirmText = 'Eliminar', confirmColor = 'var(--danger)', cancelText = 'Cancelar' } = {}) {
    return new Promise(resolve => {
      const id = 'pixModalConfirm';
      let existing = document.getElementById(id);
      if (existing) existing.remove();

      const el = document.createElement('div');
      el.id = id;
      el.className = 'modal-overlay active';
      el.innerHTML = `<div class="modal-sheet" style="padding:24px;text-align:center">
        <h3 style="margin:0 0 12px;font-size:20px;color:var(--text)">${escH(title)}</h3>
        <p style="margin:0 0 24px;font-size:16px;color:var(--text-muted)">${escH(message)}</p>
        <div style="display:flex;gap:12px">
          <button class="action-btn secondary" style="flex:1;padding:16px;font-size:16px;border-radius:12px" id="pixConfirmNo">${escH(cancelText)}</button>
          <button class="action-btn" style="flex:1;padding:16px;font-size:16px;border-radius:12px;background:${confirmColor};color:#fff;border:none" id="pixConfirmYes">${escH(confirmText)}</button>
        </div>
      </div>`;
      document.body.appendChild(el);

      document.getElementById('pixConfirmNo').onclick = () => { el.remove(); resolve(false); };
      document.getElementById('pixConfirmYes').onclick = () => { el.remove(); resolve(true); };
    });
  }
};

class PixApp {
  constructor() {
    this.currentView = 'projects';
    this.currentProject = null;
    this.currentField = null;
    this.currentPoint = null;
    this.isNavigating = false;
    this.collectForm = {};
    this.isOnline = navigator.onLine;
  }

  async init() {
    // DB already initialized in boot flow (DOMContentLoaded)

    // PWA Install - use global prompt captured before login
    if (deferredInstallPrompt) {
      this.deferredInstallPrompt = deferredInstallPrompt;
      this.showInstallBanner();
    }
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e;
      deferredInstallPrompt = e;
      this.showInstallBanner();
    });

    // Online/offline detection
    window.addEventListener('online', () => {
      this.isOnline = true;
      this.updateConnectionStatus();
      // Refresh sync-status card if visible
      if (document.getElementById('view-sync')?.classList.contains('active')) {
        this.updateSyncStats().catch(() => {});
      }
    });
    window.addEventListener('offline', () => {
      this.isOnline = false;
      this.updateConnectionStatus();
      if (document.getElementById('view-sync')?.classList.contains('active')) {
        this.updateSyncStats().catch(() => {});
      }
    });

    // Init navigation
    this.initNavigation();
    this.updateConnectionStatus();

    // v3.18.0: incremental track flush. Every 500 GPS points the GPS module
    // hands us a snapshot; we upsert it under a stable id so a kill mid-track
    // doesn't lose hours of route. Final flush happens on stopTracking().
    gpsNav.onTrackChunkReady = (snapshot) => {
      this._persistTrackSnapshot(snapshot, 'incremental').catch(e => {
        console.warn('[Track] incremental flush failed:', e.message);
      });
    };

    // Load saved settings
    const collector = await pixDB.getSetting('collectorName');
    if (collector) document.querySelectorAll('#collectorName').forEach(inp => inp.value = collector);

    const clientId = await pixDB.getSetting('driveClientId');
    if (clientId) {
      // FIX: admin.js creates duplicate #driveClientId — sync all inputs
      document.querySelectorAll('#driveClientId').forEach(inp => inp.value = clientId);
      try {
        await driveSync.init(clientId);
        // C3 FIX: Use driveSync.isAuthenticated() which restores from sessionStorage
        if (driveSync.isAuthenticated()) {
          console.log('[App] Drive token restored from session');
          this._updateDriveStatus('connected');
        }
      } catch (e) { console.log('Drive init deferred'); }
    }

    // Init Cloud sync (Supabase) — guarded like Drive
    try {
      await pixCloud.init();
      this._updateCloudStatus();
      if (pixCloud.isEnabled()) {
        const cloudBtn = document.getElementById('cloudSyncBtn');
        if (cloudBtn) cloudBtn.style.display = '';
      }
    } catch (e) { console.warn('[Cloud] Init deferred:', e.message); }

    // Register device with Cloud + start heartbeat
    this._registerDevice();
    this._startDeviceHeartbeat();

    // Load projects
    this.loadProjects();

    // 1.3 FIX: Auto-backup unsynced samples to localStorage on session start
    // Survives IndexedDB corruption — separate storage mechanism
    this._autoBackupToLocalStorage();

    // Load GPS settings
    this.loadGPSSettings();

    // Show map view by default
    this.showView('map');

    // Init GPS with optimized real-time tracking
    try {
      gpsNav.startWatch(pos => {
        if (pos) {
          pixMap.updateUserPosition(pos.lat, pos.lng, pos.accuracy);
          this.updateNavPanel();
          this.updateAccuracyDisplay(pos.accuracy);
          this.updateSpeedDisplay();

          // Auto-detect point
          if (this.currentField) {
            this.autoDetectPoint();
          }
        }
      });
    } catch (e) {
      this.toast('GPS no disponible', 'warning');
    }

    // Drive auth callback — auto-reopen import modal after OAuth completes
    document.addEventListener('drive-authenticated', () => {
      console.log('[Drive] drive-authenticated event received!');
      this.toast('✓ Google Drive conectado exitosamente', 'success');
      this._updateDriveStatus('connected');
      this.updateConnectionStatus();
      // If user was trying to import when auth was triggered, reopen modal automatically
      if (this._pendingDriveImport) {
        this._pendingDriveImport = false;
        setTimeout(() => this.showImportModal(), 500);
      }
    });

    // Listen for background sync messages from service worker
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', event => {
        if (event.data && event.data.type === 'sync-samples') {
          this.syncToDrive();
        }
      });
    }

    // Auto-sync check: triggers if >24h since last sync or when online
    this._checkAutoSync();

    console.log('PIX Muestreo initialized');
  }

  // Navigation between views
  initNavigation() {
    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.addEventListener('click', () => {
        const view = btn.dataset.view;
        this.showView(view);
      });
    });
  }

  showView(viewName) {
    this.currentView = viewName;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    const viewEl = document.getElementById(`view-${viewName}`);
    if (!viewEl) return;
    viewEl.classList.add('active');
    document.querySelectorAll('.nav-item').forEach(n => {
      n.classList.toggle('active', n.dataset.view === viewName);
    });

    // Init map when showing map view (debounce to prevent double init)
    if (viewName === 'map') {
      if (this._mapInitTimer) clearTimeout(this._mapInitTimer);
      this._mapInitTimer = setTimeout(() => {
        this._mapInitTimer = null;
        if (!pixMap.map) {
          pixMap.init('map');
          if (this.currentField) {
            this.loadFieldOnMap(this.currentField);
          } else if (gpsNav.currentPosition) {
            pixMap.updateUserPosition(
              gpsNav.currentPosition.lat,
              gpsNav.currentPosition.lng,
              gpsNav.currentPosition.accuracy
            );
            pixMap.map.setView([gpsNav.currentPosition.lat, gpsNav.currentPosition.lng], 15);
          }
        } else {
          pixMap.map.invalidateSize();
          if (this.currentField && pixMap.fieldLayers.length > 0) {
            pixMap.fitBounds();
          }
        }
      }, 100);
    }

    if (viewName === 'sync') { this.updateSyncStats(); this.loadSavedFiles(); }
    if (viewName === 'projects') this.loadProjects();
    if (viewName === 'settings') { this.updateTileCacheStats(); this.loadIbraSettings(); this._updateStorageQuota(); this._loadCloudSettings(); this._updateCloudStatus(); }
    if (viewName === 'orders') pixOrders.loadOrders();
    if (viewName === 'admin') pixAdmin.renderAdminView();
  }

  // Apply role-based permissions to UI
  applyRolePermissions() {
    const role = pixAuth.getUserRole();
    const name = pixAuth.getUserName();

    // Show user info in header
    const userPill = document.getElementById('userPill');
    const userName = document.getElementById('currentUserName');
    if (userPill) userPill.style.display = 'flex';
    if (userName) userName.textContent = name;

    const navOrders = document.getElementById('navOrders');
    const navSync = document.getElementById('navSync');
    const navSettings = document.getElementById('navSettings');
    const navAdmin = document.getElementById('navAdmin');
    const btnCreateOrder = document.getElementById('btnCreateOrder');

    if (role === 'admin') {
      // Admin: show all + admin tab, hide settings tab
      if (navOrders) navOrders.classList.remove('nav-hidden');
      if (navSync) navSync.classList.remove('nav-hidden');
      if (navSettings) navSettings.classList.add('nav-hidden');
      if (navAdmin) navAdmin.classList.remove('nav-hidden');
      if (btnCreateOrder) btnCreateOrder.style.display = '';
    } else if (role === 'tecnico') {
      // Tecnico: orders + sync + settings, no admin
      if (navOrders) navOrders.classList.remove('nav-hidden');
      if (navSync) navSync.classList.remove('nav-hidden');
      if (navSettings) navSettings.classList.remove('nav-hidden');
      if (navAdmin) navAdmin.classList.add('nav-hidden');
      if (btnCreateOrder) btnCreateOrder.style.display = 'none';
    } else {
      // Cliente: only map, projects, sync (read-only)
      if (navOrders) navOrders.classList.add('nav-hidden');
      if (navSync) navSync.classList.remove('nav-hidden');
      if (navSettings) navSettings.classList.add('nav-hidden');
      if (navAdmin) navAdmin.classList.add('nav-hidden');
      if (btnCreateOrder) btnCreateOrder.style.display = 'none';
    }
  }

  // Connection status
  updateConnectionStatus() {
    const dot = document.getElementById('connectionDot');
    const label = document.getElementById('connectionLabel');
    if (!dot || !label) return;
    if (this.isOnline) {
      dot.className = 'status-dot online';
      label.textContent = 'Online';
    } else {
      dot.className = 'status-dot offline';
      label.textContent = 'Offline';
    }
  }

  // ===== PROJECTS =====
  async loadProjects() {
    let projects = await pixDB.getAll('projects');
    // Filter by role: admin sees all, tecnico sees own + assigned via orders
    if (pixAuth.currentUser && pixAuth.isTecnico()) {
      const userId = pixAuth.getUserId();
      const myOrders = await pixDB.getAllByIndex('serviceOrders', 'technicianId', userId);
      const orderProjectIds = new Set(myOrders.map(o => o.projectId).filter(Boolean));
      projects = projects.filter(p => p.userId === userId || orderProjectIds.has(p.id));
    }
    const container = document.getElementById('projectsList');

    if (projects.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/>
          </svg>
          <h3>Sin proyectos</h3>
          <p>Importa mapas desde Google Drive o crea un proyecto manual</p>
          <button class="action-btn primary" onclick="app.showImportModal()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
            Importar desde Drive
          </button>
        </div>`;
      return;
    }

    let html = '';
    for (const proj of projects) {
      const fields = await pixDB.getAllByIndex('fields', 'projectId', proj.id);
      let totalPoints = 0, collectedPoints = 0;
      for (const f of fields) {
        const points = await pixDB.getAllByIndex('points', 'fieldId', f.id);
        totalPoints += points.length;
        collectedPoints += points.filter(p => p.status === 'collected').length;
      }
      const pct = totalPoints > 0 ? Math.round(collectedPoints / totalPoints * 100) : 0;
      const badge = pct === 100 ? 'complete' : pct > 0 ? 'active' : 'pending';

      html += `
        <div class="card" onclick="app.openProject(${proj.id})">
          <div class="card-header">
            <div style="flex:1;min-width:0;">
              <div class="card-title">${escH(proj.name)}</div>
              <div class="card-subtitle">${escH(proj.client)}</div>
            </div>
            <span class="card-badge badge-${badge}">${pct}%</span>
            <button class="icon-btn-delete" onclick="event.stopPropagation();app.deleteProject(${proj.id})" title="Eliminar proyecto">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
            </button>
          </div>
          <div class="card-stats">
            <span class="stat">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>
              <strong>${fields.length}</strong> campos
            </span>
            <span class="stat">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/></svg>
              <strong>${collectedPoints}/${totalPoints}</strong> puntos
            </span>
          </div>
          <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>`;
    }
    container.innerHTML = html;
  }

  // ===== MANUAL CREATE PROJECT / FIELD =====
  async showCreateProjectModal() {
    const result = await pixModal.input('Nuevo Proyecto', [
      { name: 'name', label: 'Nombre del proyecto', placeholder: 'Ej: Hacienda San Juan', required: true },
      { name: 'client', label: 'Cliente (opcional)', placeholder: 'Ej: Juan Perez' }
    ]);
    if (!result || !result.name || !result.name.trim()) return;
    this._doCreateProject(result.name.trim(), (result.client || '').trim());
  }

  async _doCreateProject(name, client) {
    try {
      const projectId = await pixDB.add('projects', {
        name,
        client,
        source: 'manual',
        importDate: new Date().toISOString().slice(0, 10)
      });
      this.toast(`Proyecto "${name}" creado`, 'success');
      this.loadProjects();
      // Open it immediately to add fields
      this.openProject(projectId);
    } catch (e) {
      this.toast('Error: ' + e.message, 'error');
    }
  }

  async createField(projectId) {
    const result = await pixModal.input('Nuevo Campo', [
      { name: 'name', label: 'Nombre del campo', placeholder: 'Ej: Lote 5', required: true },
      { name: 'area', label: 'Area en hectareas (opcional)', placeholder: 'Ej: 45.2', type: 'number' }
    ]);
    if (!result || !result.name || !result.name.trim()) return;
    const name = result.name;
    const area = result.area ? parseFloat(result.area) : null;

    try {
      const fieldId = await pixDB.add('fields', {
        projectId,
        name: name.trim(),
        area: (area && !isNaN(area)) ? area : null,
        boundary: null
      });
      this.toast(`Campo "${name.trim()}" creado`, 'success');

      // Refresh the project view
      if (this.currentProject && this.currentProject.id === projectId) {
        this.openProject(projectId);
      }
    } catch (e) {
      this.toast('Error: ' + e.message, 'error');
    }
  }

  async openProject(projectId) {
    this.currentProject = await pixDB.get('projects', projectId);
    const fields = await pixDB.getAllByIndex('fields', 'projectId', projectId);

    const container = document.getElementById('projectsList');
    let html = `
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px;">
        <button class="fab-btn secondary" onclick="app.loadProjects()" style="width:36px;height:36px;">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 18l-6-6 6-6"/></svg>
        </button>
        <div style="flex:1;min-width:0;">
          <div class="card-title">${escH(this.currentProject.name)}</div>
          <div class="card-subtitle">${fields.length} campos</div>
        </div>
        <button class="fab-btn primary" onclick="app.createField(${this.currentProject.id})" style="width:36px;height:36px;" title="Agregar campo">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px;height:18px"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
        <button class="icon-btn-delete" onclick="app.deleteProject(${this.currentProject.id})" title="Eliminar proyecto">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
        </button>
      </div>`;

    for (const field of fields) {
      const points = await pixDB.getAllByIndex('points', 'fieldId', field.id);
      const collected = points.filter(p => p.status === 'collected').length;
      const pct = points.length > 0 ? Math.round(collected / points.length * 100) : 0;

      html += `
        <div class="card" onclick="app.openField(${field.id})">
          <div class="card-header">
            <div style="flex:1;min-width:0;">
              <div class="card-title">${escH(field.name)}</div>
              <div class="card-subtitle">${field.area ? field.area.toFixed(1) + ' ha' : ''}</div>
            </div>
            <span class="card-badge badge-${pct === 100 ? 'complete' : pct > 0 ? 'active' : 'pending'}">${collected}/${points.length}</span>
            <button class="icon-btn-delete" onclick="event.stopPropagation();app.deleteField(${field.id})" title="Eliminar campo">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
            </button>
          </div>
          <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>`;
    }

    container.innerHTML = html;
  }

  async openField(fieldId) {
    this.currentField = await pixDB.get('fields', fieldId);
    // Show map view FIRST so the map container exists
    this.showView('map');
    // Wait for map to initialize, then load field
    let mapRetries = 0;
    const waitForMap = () => {
      if (pixMap.map) {
        if (this.currentField) this.loadFieldOnMap(this.currentField);
      } else if (mapRetries++ < 20) {
        setTimeout(waitForMap, 150);
      } else {
        console.warn('[App] Map failed to initialize after 3s');
      }
    };
    setTimeout(waitForMap, 200);
  }

  async loadFieldOnMap(field) {
    if (!pixMap.map) return;
    pixMap.clearAll();

    // Check if field has zonas metadata (from project JSON import)
    if (field.boundary && field.zonasMetadata && field.zonasMetadata.length > 0) {
      pixMap.addZonasColored(field.boundary, field.zonasMetadata);
    } else if (field.boundary) {
      pixMap.addFieldBoundary(field.boundary, field.name);
    }

    // Load points
    const points = await pixDB.getAllByIndex('points', 'fieldId', field.id);
    if (points.length > 0) {
      const hasTypes = points.some(p => p.tipo || (p.properties && p.properties.tipo));
      if (hasTypes) {
        pixMap.addTypedSamplePoints(points, point => this.onPointClick(point));
      } else {
        pixMap.addSamplePoints(points, point => this.onPointClick(point));
      }
    }

    // Fit bounds with retry — WebView may need extra time to render
    pixMap.fitBounds();
    setTimeout(() => {
      pixMap.map.invalidateSize();
      pixMap.fitBounds();
    }, 500);
    setTimeout(() => pixMap.fitBounds(), 1500);

    // Update header
    const areaStr = field.area ? ` (${field.area.toFixed(1)} ha)` : '';
    document.getElementById('currentFieldName').textContent = field.name + areaStr;
    document.getElementById('navPanel').style.display = 'block';

    // Auto-prefetch tiles for field area (background, non-blocking)
    this._prefetchFieldTiles(field);

    // Auto-start GPS tracking when entering a field
    this._ensureTracking();

    // Auto-navigate to first pending point
    setTimeout(() => this.nextPoint(), 800);
  }

  // Pre-fetch satellite tiles for field area at useful zoom levels
  async _prefetchFieldTiles(field) {
    if (!pixMap.map || !field.boundary) return;
    try {
      const layers = pixMap.fieldLayers;
      if (layers.length === 0) return;
      const group = L.featureGroup(layers);
      const bounds = group.getBounds();
      if (!bounds.isValid()) return;

      const padded = bounds.pad(0.3); // 30% padding around field
      // Only pre-fetch zoom 15-18 (most useful for field navigation)
      const estimate = pixMap.estimateTileCount(padded, 15, 18);
      if (estimate.tileCount > 500) return; // Don't auto-fetch huge areas

      console.log(`[Map] Auto-prefetch: ~${estimate.tileCount} tiles (~${estimate.estimatedSizeMB}MB)`);
      await pixMap.preloadTiles(padded, 15, 18);
    } catch (e) {
      console.warn('[Map] Tile prefetch skipped:', e.message);
    }
  }

  // ===== POINT INTERACTION =====
  onPointClick(point) {
    this.currentPoint = point;

    if (point.status === 'collected') {
      this.toast(`Punto ${point.name} ya recolectado`, 'warning');
      return;
    }

    // Start navigation to point
    gpsNav.setTarget(point.lat, point.lng, point.name);
    document.getElementById('navTargetName').textContent = `Punto ${point.name}`;
    pixMap.updatePointStatus(point.id, 'current');
    this.isNavigating = true;
    this._arrivedNotified = false; // Reset arrival flag for new target
    if (this._arrivalBeepInterval) {
      clearInterval(this._arrivalBeepInterval);
      this._arrivalBeepInterval = null;
    }
    // v3.17: acquire screen wake-lock so GPS + audio keep working when técnico
    // puts phone in pocket during a long walk. Released on arrival / zone end.
    this._acquireWakeLock().catch(() => {});
  }

  // Screen wake-lock — v3.17 field-ergonomics upgrade.
  // WebView + PWA both support navigator.wakeLock. We keep screen awake so
  // the GPS watcher stays in foreground-priority mode. Released explicitly
  // when navigation stops so we don't drain battery unnecessarily.
  async _acquireWakeLock() {
    try {
      if (!('wakeLock' in navigator)) return; // older webview
      if (this._wakeLock) return;              // already held
      this._wakeLock = await navigator.wakeLock.request('screen');
      this._wakeLock.addEventListener('release', () => {
        // OS auto-released (user switched app, screen timed out). Will be
        // re-acquired next time visibility returns while still navigating.
        this._wakeLock = null;
      });
      // Re-acquire on visibility change (foregrounded while still navigating)
      if (!this._wakeLockVisibilityBound) {
        this._wakeLockVisibilityBound = true;
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible' && this.isNavigating && !this._wakeLock) {
            this._acquireWakeLock().catch(() => {});
          }
        });
      }
    } catch (e) {
      // Non-fatal — some devices just deny the request.
      console.warn('[App] wakeLock request failed:', e.message || e);
    }
  }

  async _releaseWakeLock() {
    try {
      if (this._wakeLock) {
        await this._wakeLock.release();
        this._wakeLock = null;
      }
    } catch (_) { /* ignore */ }
  }

  updateNavPanel() {
    if (!gpsNav.targetPoint || !gpsNav.currentPosition) return;

    const dist = gpsNav.distanceTo(
      gpsNav.currentPosition.lat, gpsNav.currentPosition.lng,
      gpsNav.targetPoint.lat, gpsNav.targetPoint.lng
    );
    const bearing = gpsNav.bearingTo(
      gpsNav.currentPosition.lat, gpsNav.currentPosition.lng,
      gpsNav.targetPoint.lat, gpsNav.targetPoint.lng
    );

    const distText = dist < 1000 ? `${Math.round(dist)}m` : `${(dist/1000).toFixed(1)}km`;
    const dirText = gpsNav.compassDirection(bearing);

    document.getElementById('navDistance').innerHTML =
      dist < 1000 ? `${Math.round(dist)}<small>m</small>` : `${(dist/1000).toFixed(1)}<small>km</small>`;
    document.getElementById('navDirection').textContent =
      `Dirección: ${dirText} (${Math.round(bearing)}°)`;

    // 2.1: Floating overlay on map — always visible while walking
    const overlay = document.getElementById('mapDistOverlay');
    if (overlay) {
      const name = gpsNav.targetPoint.name || '';
      overlay.innerHTML = `<span class="dist-arrow">→</span>${distText} ${dirText}<span class="dist-name">${escH(name)}</span>`;
      overlay.style.display = '';
    }

    // Draw nav line
    pixMap.drawNavigationLine(
      gpsNav.currentPosition.lat, gpsNav.currentPosition.lng,
      gpsNav.targetPoint.lat, gpsNav.targetPoint.lng
    );

    // Show speed while navigating
    const speedEl = document.getElementById('navSpeed');
    if (speedEl) {
      if (gpsNav.isMoving) {
        speedEl.textContent = `${gpsNav.getSpeedKmh()} km/h`;
        speedEl.style.display = '';
      } else {
        speedEl.textContent = 'Parado';
        speedEl.style.display = '';
      }
    }

    // Arrival alarm: when entering the 3m radius, fire the fanfare once
    // (vibration + arrival beep + toast) and start a continuous beep loop
    // that keeps sounding while the técnico stays inside 3m. The loop stops
    // automatically when they walk out of range (e.g. GPS jitter), when
    // they collect the sample, or when navigation moves to the next point.
    //
    // v3.18.0: dynamic accuracy margin. Pure `dist < 3` was unreachable on
    // smartphones with poor GNSS (±10–15 m typical). Now we expand the
    // arrival ring proportionally to GPS accuracy, capped at +5 m so we
    // don't false-trigger 8 m away with great GPS. Tunable via
    // ARRIVAL_BASE_RADIUS / ARRIVAL_ACC_FLOOR / ARRIVAL_ACC_MAX_MARGIN.
    const ARRIVAL_BASE_RADIUS = 3;        // m — what the technician aims for
    const ARRIVAL_ACC_FLOOR   = 5;        // m — accuracy below this adds nothing
    const ARRIVAL_ACC_MAX_MARGIN = 5;     // m — cap on the dynamic margin
    const acc = (gpsNav.currentPosition && gpsNav.currentPosition.accuracy) || 0;
    const dynamicMargin = Math.min(
      ARRIVAL_ACC_MAX_MARGIN,
      Math.max(0, (acc - ARRIVAL_ACC_FLOOR) * 0.5)
    );
    const arrivalRadius = ARRIVAL_BASE_RADIUS + dynamicMargin;
    if (dist < arrivalRadius && this.isNavigating) {
      if (!this._arrivedNotified) {
        this._arrivedNotified = true;
        if (navigator.vibrate) navigator.vibrate([300, 100, 300, 100, 300]);
        this._playArrivalBeep();
        // Surface the actual ring used (so a tech with poor GPS knows the beep
        // tolerated their accuracy); fall back to "3m" wording when it's exact.
        const ringTxt = arrivalRadius > ARRIVAL_BASE_RADIUS + 0.5
          ? `Llegaste al punto (±${Math.round(arrivalRadius)}m por precisión GPS)`
          : 'Llegaste al punto!';
        this.toast(ringTxt, 'success');
        // Start continuous tick beep — soft 660Hz pulse every 600ms while inside.
        this._arrivalBeepInterval = setInterval(() => {
          this._playApproachBeep();
        }, 600);
      }
    } else if (this._arrivedNotified) {
      // Walked out of the arrival ring — stop the loop and re-arm so it
      // re-triggers (with vibration) if the técnico walks back in.
      clearInterval(this._arrivalBeepInterval);
      this._arrivalBeepInterval = null;
      this._arrivedNotified = false;
    }
  }

  updateAccuracyDisplay(accuracy) {
    const el = document.getElementById('navAccuracy');
    if (!el) return;
    const rounded = Math.round(accuracy);
    el.textContent = `Precisión GPS: ±${rounded}m`;
    el.className = 'nav-accuracy ' + (rounded <= 5 ? 'good' : rounded <= 15 ? 'medium' : 'poor');

    // Update quality bar
    const quality = gpsNav.getGPSQuality();
    const fill = document.getElementById('gpsQualityFill');
    if (fill) {
      fill.style.width = quality + '%';
      fill.className = 'gps-quality-fill ' + (quality >= 75 ? 'good' : quality >= 40 ? 'medium' : 'poor');
    }

    // Native GNSS satellite info (Level 2 bridge)
    const gnss = gpsNav.getGNSSDisplayInfo();

    // Update satellite info row (only visible when native bridge is active)
    const satRow = document.getElementById('gnssSatRow');
    if (satRow) {
      if (gnss.available) {
        satRow.style.display = 'flex';
        const satEl = document.getElementById('gnssSatText');
        if (satEl) satEl.textContent = `${gnss.satText} | ${gnss.constellationText}${gnss.hasDualFreq ? ' | L1+L5' : ''}`;
      } else {
        satRow.style.display = 'none';
      }
    }

    // Update status row
    const statusRow = document.getElementById('gpsStatusRow');
    const statusDot = document.getElementById('gpsStatusDot');
    const statusText = document.getElementById('gpsStatusText');
    if (statusRow) {
      statusRow.style.display = 'flex';

      // Build HDOP text — real or estimated
      const hdop = gpsNav.getEstimatedHDOP();
      const hdopPrefix = gpsNav.hasRealHDOP() ? 'HDOP' : 'HDOP~';
      const hdopStr = hdop ? `${hdopPrefix}${hdop}` : 'HDOP ?';

      // Build status text with native GNSS data when available
      if (gpsNav.isWarmedUp && gpsNav.isStabilized) {
        statusDot.className = 'gps-status-dot ready';
        if (gnss.available) {
          const fix3d = gnss.fixType === 3 ? '3D' : gnss.fixType === 2 ? '2D' : '';
          statusText.textContent = `Listo ${fix3d} | ${hdopStr} | ${gnss.satText} | Estable`;
        } else {
          statusText.textContent = `Listo | ${hdopStr} | Estable`;
        }
      } else if (gpsNav.isWarmedUp) {
        statusDot.className = 'gps-status-dot warming';
        if (gnss.available) {
          statusText.textContent = `${hdopStr} | ${gnss.satText} | Estabilizando...`;
        } else {
          statusText.textContent = 'GPS listo, estabilizando posición...';
        }
      } else {
        statusDot.className = 'gps-status-dot warming';
        if (gnss.available && gnss.usedSats > 0) {
          statusText.textContent = `Calentando | ${gnss.satText} | ${gnss.constellationText}`;
        } else {
          statusText.textContent = 'GPS calentando, espera mejor señal...';
        }
      }
    }
  }

  // M8 FIX: Debounced auto-detect (runs max once per 3 seconds)
  _autoDetectThrottle = 0;
  async autoDetectPoint() {
    if (!gpsNav.currentPosition || this.isNavigating) return;
    const now = Date.now();
    if (now - this._autoDetectThrottle < 3000) return;
    this._autoDetectThrottle = now;

    const pos = gpsNav.currentPosition;
    const points = await pixDB.getAllByIndex('points', 'fieldId', this.currentField.id);
    const pending = points.filter(p => p.status === 'pending');

    for (const pt of pending) {
      const dist = gpsNav.distanceTo(pos.lat, pos.lng, pt.lat, pt.lng);
      const detectionRadius = this._gpsSettings?.detectionRadius || 15;

      if (dist < detectionRadius && pos.accuracy < detectionRadius * 2) {
        // Auto-select this point for collection
        this.currentPoint = pt;
        gpsNav.setTarget(pt.lat, pt.lng, pt.name);
        document.getElementById('navTargetName').textContent = `Punto ${pt.name}`;
        pixMap.updatePointStatus(pt.id, 'current');

        try { if (navigator.vibrate) navigator.vibrate([100, 50, 100]); } catch (_) {}
        this.toast(`Punto ${pt.name} detectado (${Math.round(dist)}m)`, 'success');
        break;
      }
    }
  }

  // Auto-detect field from GPS position (DataFarm auto-populate feature)
  // Checks all fields in current project to find which one contains the GPS position
  // ===== GPS SETTINGS =====
  async saveGPSSetting(key, value) {
    await pixDB.setSetting('gps_' + key, value);
    await this.loadGPSSettings();          // antes el cambio recién valía al reiniciar la app
    this.toast(`GPS: ${key} = ${value}`, 'info');
  }

  async loadGPSSettings() {
    // FIX: admin.js creates duplicate GPS setting IDs — update ALL matching elements
    const minAcc = await pixDB.getSetting('gps_minAccuracy');
    if (minAcc) document.querySelectorAll('#gpsMinAccuracy').forEach(el => el.value = minAcc);
    const avgSamples = await pixDB.getSetting('gps_avgSamples');
    if (avgSamples) document.querySelectorAll('#gpsAvgSamples').forEach(el => el.value = avgSamples);
    const kalman = await pixDB.getSetting('gps_kalmanEnabled');
    if (kalman !== null && kalman !== undefined) document.querySelectorAll('#gpsKalmanEnabled').forEach(el => el.value = kalman);
    const detRadius = await pixDB.getSetting('gps_detectionRadius');

    // Store settings for quick access — optimized defaults for precision agriculture
    this._gpsSettings = {
      minAccuracy: parseFloat(minAcc) || 5,
      avgSamples: Math.max(10, parseInt(avgSamples) || 15),
      kalmanEnabled: kalman !== '0' && kalman !== 'false',      // cada pantalla de Ajustes guarda uno distinto
      detectionRadius: parseFloat(detRadius) || 8
    };
    gpsNav.filtroActivo = this._gpsSettings.kalmanEnabled;
  }

  // ===== OFFLINE TILE DOWNLOAD =====
  async downloadTilesOffline() {
    if (!pixMap.map) {
      this.toast('Abre el mapa primero', 'warning');
      return;
    }

    // Get bounds from field layers or current map view
    let bounds;
    if (pixMap.fieldLayers.length > 0) {
      const group = L.featureGroup(pixMap.fieldLayers);
      bounds = group.getBounds().pad(0.2); // 20% padding
    } else {
      bounds = pixMap.map.getBounds().pad(0.1);
    }

    if (!bounds || !bounds.isValid()) {
      this.toast('Sin área para descargar', 'warning');
      return;
    }

    // Check if preloadTiles exists
    if (typeof pixMap.preloadTiles !== 'function') {
      this.toast('Módulo de tiles offline no disponible', 'error');
      return;
    }

    // Estimate
    const estimate = pixMap.estimateTileCount(bounds, 13, 18);
    const progressEl = document.getElementById('tileDownloadProgress');
    const fillEl = document.getElementById('tileProgressFill');
    const textEl = document.getElementById('tileProgressText');

    this.toast(`Descargando ~${estimate.tileCount} tiles (~${estimate.estimatedSizeMB.toFixed(1)} MB)...`, 'info');

    if (progressEl) progressEl.style.display = 'block';

    try {
      const result = await pixMap.preloadTiles(bounds, 13, 18, (downloaded, total, zoom) => {
        const pct = Math.round((downloaded / total) * 100);
        if (fillEl) fillEl.style.width = pct + '%';
        if (textEl) textEl.textContent = `Zoom ${zoom}: ${downloaded}/${total} tiles (${pct}%)`;
      });
      this.toast(`Mapa offline listo: ${result.downloaded} tiles (${result.cacheSizeMB || '?'} MB)`, 'success');
    } catch (e) {
      this.toast('Error descargando tiles: ' + e.message, 'error');
    } finally {
      if (progressEl) progressEl.style.display = 'none';
    }
    this.updateTileCacheStats();
  }

  async clearTileCache() {
    if (typeof pixMap.clearTileCache === 'function') {
      await pixMap.clearTileCache();
      this.toast('Cache de tiles eliminado', 'info');
      this.updateTileCacheStats();
    }
  }

  async updateTileCacheStats() {
    // FIX: admin.js duplicates #tileCacheStats — update all instances
    const els = document.querySelectorAll('#tileCacheStats');
    if (!els.length) return;
    const el = els[0];
    if (typeof pixMap.getCacheStats === 'function') {
      try {
        const stats = await pixMap.getCacheStats();
        el.textContent = `Cache: ${stats.tileCount} tiles (~${stats.estimatedSizeMB.toFixed(1)} MB)`;
      } catch (e) {
        el.textContent = 'Cache: no disponible';
      }
    }
  }

  // 2.4: Storage quota display
  async _updateStorageQuota() {
    const est = await pixDB.storageEstimate();
    const textEl = document.getElementById('storageText');
    const fillEl = document.getElementById('storageFill');
    if (!textEl || !fillEl) return;
    const usageMB = (est.usage / (1024 * 1024)).toFixed(1);
    const quotaMB = (est.quota / (1024 * 1024)).toFixed(0);
    textEl.textContent = `${usageMB} MB / ${quotaMB} MB (${est.percentUsed}%)`;
    fillEl.style.width = Math.min(est.percentUsed, 100) + '%';
    fillEl.className = 'storage-fill ' + (est.percentUsed < 60 ? 'ok' : est.percentUsed < 80 ? 'warn' : 'danger');
  }

  // ===== COLLECT SAMPLE =====
  // v3.17: wrapped in try/catch so a transient DB/render glitch never leaves
  // the técnico stuck on a blank form with no feedback.
  async openCollectForm() {
    try {
    if (!this.currentPoint) {
      this.toast('Selecciona un punto en el mapa', 'warning');
      return;
    }

    // PROXIMITY INFO: show distance but NEVER block collection
    if (gpsNav.currentPosition && this.currentPoint) {
      const distToPoint = gpsNav.distanceTo(
        gpsNav.currentPosition.lat, gpsNav.currentPosition.lng,
        this.currentPoint.lat, this.currentPoint.lng
      );
      if (distToPoint > 3) {
        this.toast(`Distancia al punto: ${Math.round(distToPoint)}m`, 'warning');
      }
    }

    // Detect if this is a principal or submuestra
    const isSubmuestra = this._detectPointType(this.currentPoint) === 'submuestra';
    const zona = this._detectZone(this.currentPoint);

    document.getElementById('collectPointName').textContent = isSubmuestra
      ? `Submuestra ${this.currentPoint.name} (Zona ${zona})`
      : `Punto Principal ${this.currentPoint.name} (Zona ${zona})`;
    document.getElementById('collectCoords').textContent =
      `${this.currentPoint.lat.toFixed(6)}, ${this.currentPoint.lng.toFixed(6)}`;

    // Reset form
    document.getElementById('barcodeValue').textContent = 'Sin escanear';
    document.getElementById('barcodeDisplay').classList.remove('scanned');
    const ibraDetailsEl = document.getElementById('ibraDetails');
    if (ibraDetailsEl) ibraDetailsEl.style.display = 'none';
    document.getElementById('sampleNotes').value = '';
    document.getElementById('photoPreviewImg').style.display = 'none';
    document.getElementById('photoPlaceholder').style.display = 'flex';
    this.collectForm = { barcode: null, photo: null, parsedIBRA: null };

    // SIMPLE vs COMPLETE form: hide fields for submuestras
    const qrGroup = document.getElementById('barcodeDisplay')?.closest('.form-group');
    const typeGroup = document.getElementById('sampleType')?.closest('.form-group');
    const photoGroup = document.getElementById('photoPreviewImg')?.closest('.form-group');
    const collectorGroup = document.getElementById('collectorField')?.closest('.form-group');
    const saveBtn = document.querySelector('#collectModal .sync-btn');

    // Photo DISABLED — not needed for field sampling workflow
    if (photoGroup) photoGroup.style.display = 'none';

    // ALWAYS re-enable save button (it stays disabled after previous successful save)
    if (saveBtn) { saveBtn.disabled = false; }

    if (isSubmuestra) {
      // SIMPLE form: hide QR, type, collector
      if (qrGroup) qrGroup.style.display = 'none';
      if (typeGroup) typeGroup.style.display = 'none';
      if (collectorGroup) collectorGroup.style.display = 'none';
      if (saveBtn) saveBtn.textContent = 'Confirmar submuestra';
    } else {
      // COMPLETE form: show QR, type, collector (no photo)
      if (qrGroup) qrGroup.style.display = '';
      if (typeGroup) typeGroup.style.display = '';
      if (collectorGroup) collectorGroup.style.display = '';
      if (saveBtn) saveBtn.textContent = 'Guardar Muestra';
    }

    // Set default collector
    const collector = await pixDB.getSetting('collectorName');
    if (collector) document.getElementById('collectorField').value = collector;

    // Auto-adjust depth
    this.autoAdjustDepth();

    // Show modal
    document.getElementById('collectModal').classList.add('active');
    } catch (e) {
      console.error('[App] openCollectForm error:', e);
      this.toast('Error abriendo formulario: ' + (e.message || 'desconocido'), 'error');
    }
  }

  closeCollectForm() {
    document.getElementById('collectModal').classList.remove('active');
  }

  // Scan barcode - with IBRA Megalab QR parsing
  async scanBarcode() {
    document.getElementById('scannerOverlay').classList.add('active');
    try {
      await barcodeScanner.init('scannerViewfinder', async (code) => {
        // Stop scanner FIRST to release camera before UI updates
        // This prevents the "scanner still active" race condition
        try { await barcodeScanner.stop(); } catch (e) { /* ignore stop errors */ }

        // Parse the scanned code (detect IBRA Megalab format)
        const parsed = BarcodeScanner.parseIBRA(code);
        this.collectForm.barcode = code;
        this.collectForm.parsedIBRA = parsed;

        // Update barcode display
        const barcodeValue = document.getElementById('barcodeValue');
        const barcodeDisplay = document.getElementById('barcodeDisplay');
        if (barcodeDisplay) barcodeDisplay.classList.add('scanned');

        if (parsed.isIBRA && parsed.sampleId) {
          // Show IBRA parsed info
          if (barcodeValue) barcodeValue.innerHTML = `
            <span class="ibra-badge">IBRA</span> ${escH(parsed.sampleId)}
          `;

          // Show details below the barcode display
          const detailsEl = document.getElementById('ibraDetails');
          const summary = BarcodeScanner.formatIBRADisplay(parsed);
          if (summary && detailsEl) {
            detailsEl.textContent = summary;
            detailsEl.style.display = 'block';
          }

          // Auto-fill depth if IBRA QR provides it
          if (parsed.depth) {
            const depthNorm = parsed.depth.replace(/\s/g, '');
            const depthBtn = document.querySelector(`.depth-chip[data-depth="${depthNorm}"]`);
            if (depthBtn) {
              this.selectDepth(depthBtn, depthNorm);
            }
          }

          // Auto-fill sample type if IBRA QR provides it
          if (parsed.sampleType) {
            const typeMap = {
              'quimico': 'quimico', 'quimica': 'quimico', 'chemical': 'quimico',
              'fertilidade': 'fertilidad', 'fertilidad': 'fertilidad',
              'fisico': 'fisico', 'fisica': 'fisico', 'physical': 'fisico',
              'micro': 'microbiologico', 'microbiologico': 'microbiologico',
              'nematodo': 'nematodos', 'nematodos': 'nematodos', 'nematoide': 'nematodos',
              'carbono': 'carbono', 'carbon': 'carbono',
              'completo': 'completo', 'complete': 'completo'
            };
            const mapped = typeMap[parsed.sampleType.toLowerCase()] || null;
            if (mapped) {
              document.getElementById('sampleType').value = mapped;
            }
          }

          this.toast(`IBRA Megalab: ${parsed.sampleId}`, 'success');
        } else {
          // Generic barcode/QR
          if (barcodeValue) barcodeValue.textContent = code;
          const detailsEl = document.getElementById('ibraDetails');
          if (detailsEl) detailsEl.style.display = 'none';
          this.toast(`Código: ${code}`, 'success');
        }

        document.getElementById('scannerOverlay').classList.remove('active');
      });
    } catch (e) {
      this.toast('Error al iniciar cámara', 'error');
      this.closeScannerOverlay();
    }
  }

  async closeScannerOverlay() {
    try { await barcodeScanner.stop(); } catch (e) { /* ignore stop errors */ }
    const overlay = document.getElementById('scannerOverlay');
    if (overlay) overlay.classList.remove('active');
  }

  // Take photo
  async takePhoto() {
    try {
      const photo = await BarcodeScanner.takePhoto();
      this.collectForm.photo = photo;
      const img = document.getElementById('photoPreviewImg');
      img.src = photo;
      img.style.display = 'block';
      document.getElementById('photoPlaceholder').style.display = 'none';
    } catch (e) {
      console.error('Photo error:', e);
    }
  }

  // Select depth
  selectDepth(btn, depth) {
    document.querySelectorAll('.depth-chip').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    this.collectForm.depth = depth;
  }

  // Save sample
  async saveSample() {
    // C1: Guard against null currentPoint/currentField
    if (!this.currentPoint || !this.currentField) {
      this.toast('No hay punto seleccionado', 'error');
      return;
    }
    // Duplicate prevention: check if point already collected
    if (this.currentPoint.status === 'collected') {
      this.toast('Este punto ya fue recolectado', 'warning');
      return;
    }
    // Block save button during GPS averaging to prevent duplicates
    const saveBtn = document.querySelector('#collectModal .sync-btn');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Guardando...'; }

    const isSubmuestra = this._detectPointType(this.currentPoint) === 'submuestra';
    const depth = this.collectForm.depth || document.querySelector('.depth-chip.active')?.dataset.depth || '0-20';
    const sampleType = document.getElementById('sampleType').value;
    const collector = document.getElementById('collectorField').value || await pixDB.getSetting('collectorName') || '';
    const notes = document.getElementById('sampleNotes').value;

    // Validations only for principal points (subs inherit from principal)
    if (!isSubmuestra) {
      if (!sampleType || sampleType === '' || sampleType === 'none') {
        this.toast('Selecciona el tipo de análisis', 'warning');
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Guardar Muestra'; }
        return;
      }
      if (!collector || collector.trim() === '') {
        this.toast('Ingresa el nombre del colector', 'warning');
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Guardar Muestra'; }
        document.getElementById('collectorField').focus();
        return;
      }
      // Save collector name for subs to inherit
      await pixDB.setSetting('collectorName', collector.trim());
      // Save sampleType for subs to inherit
      await pixDB.setSetting('lastSampleType', sampleType);
    }

    // Build IBRA metadata if available
    const ibraData = this.collectForm.parsedIBRA || null;

    // A1 FIX: GPS averaging with cancel support + timeout guard.
    // Umbral único de precisión, compartido con gpsNav.averagePosition().
    const maxAcceptableAccuracy = (typeof GPSNavigator !== 'undefined' && GPSNavigator.MAX_ACCEPTABLE_ACCURACY_M) || 20;
    const avgMaxWaitMs = (typeof GPSNavigator !== 'undefined' && GPSNavigator.AVG_MAX_WAIT_MS) || 20000;
    const hasFix = !!gpsNav.posicionFresca();
    const objetivo = this._gpsSettings?.minAccuracy || 5;
    let gpsDetail = null;

    // Lejos del punto planificado: puede ser otro punto. Se avisa, sin impedir guardar.
    if (hasFix) {
      const p0 = gpsNav.currentPosition;
      const lejos = gpsNav.distanceTo(p0.lat, p0.lng, this.currentPoint.lat, this.currentPoint.lng);
      if (lejos > 15 + p0.accuracy) {
        const sigue = await pixModal.confirm('Estás lejos del punto',
          `Estás a ${Math.round(lejos)} m de ${this.currentPoint.name}. ¿Guardar la muestra aquí?`,
          { confirmText: 'Guardar aquí', confirmColor: 'var(--warning, #f59e0b)', cancelText: 'Volver' });
        if (!sigue) { if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Guardar Muestra'; } return; }
      }
    }

    // Sin fix GPS: NO guardar silenciosamente la coordenada PLANIFICADA como si
    // fuera la colectada (antes: `currentPosition?.lat || currentPoint.lat`).
    // Se pide confirmación explícita y la muestra queda marcada.
    let gpsLat, gpsLng, gpsAcc, gpsMethod, positionSource, gpsFix;
    if (!hasFix) {
      const goOn = await pixModal.confirm(
        'Sin señal GPS',
        'No hay posición GPS. La muestra se guardará con la coordenada PLANIFICADA del punto (no la real). ¿Continuar?',
        { confirmText: 'Guardar igual', confirmColor: 'var(--warning, #f59e0b)', cancelText: 'Esperar GPS' }
      );
      if (!goOn) {
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Guardar Muestra'; }
        return;
      }
      gpsLat = this.currentPoint.lat;
      gpsLng = this.currentPoint.lng;
      gpsAcc = null;
      gpsMethod = 'planned_fallback';
      positionSource = 'planned';
      gpsFix = false;
    } else {
      gpsLat = gpsNav.currentPosition.lat;
      gpsLng = gpsNav.currentPosition.lng;
      gpsAcc = gpsNav.currentPosition.accuracy || null;
      gpsMethod = 'single';
      positionSource = 'gps';
      gpsFix = true;

      if (typeof gpsNav.averagePosition === 'function') {
        try {
          const avgSamples = this._gpsSettings?.avgSamples || 15;
          this.toast('Midiendo el punto. Quédate quieto con el teléfono a la altura del pecho.', 'info');

          // Un solo presupuesto de tiempo (default 20 s) que el promedio respeta
          // internamente — antes había un race externo de 15 s contra un timeout
          // interno de samples*1500+15000, dejando el watchPosition huérfano.
          const avg = await gpsNav.averagePosition(avgSamples, 1500, (taken, total, acc, estado) => {
            const txt = estado === 'moviendo' ? 'Quédate quieto…' : `Midiendo ${Math.min(taken, total)}/${total} · ±${acc.toFixed(1)} m`;
            const el = document.getElementById('collectCoords');
            if (el) el.textContent = txt;
            if (saveBtn) saveBtn.textContent = txt;
          }, { maxWaitMs: avgMaxWaitMs, maxAcceptableAccuracy, targetAccuracy: objetivo });
          gpsLat = avg.lat;
          gpsLng = avg.lng;
          gpsAcc = avg.accuracy;
          gpsMethod = `averaged_${avg.samples}pts`;
          gpsDetail = { source: avg.source, external: avg.external, reported: avg.reported, spread: avg.spread,
            used: avg.samplesUsed, seconds: Math.round(avg.durationMs / 1000) };
        } catch (e) {
          console.warn('GPS averaging failed, using single reading:', e.message);
          // Fallback a lectura simple: refrescar con la última posición conocida
          const p = gpsNav.posicionFresca();
          if (!p || p.speed > 0.7) {
            this.toast(p ? e.message : 'Se perdió la señal GPS. Espera unos segundos e intenta de nuevo.', 'warning');
            if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Guardar Muestra'; }
            return;
          }
          gpsLat = p.lat; gpsLng = p.lng; gpsAcc = p.accuracy || null;
          gpsMethod = 'single_fallback';
          this.toast('GPS: usando lectura simple', 'warning');
        }
      }

      // El fallback simple aplica el MISMO umbral que el promedio: si la
      // precisión lo supera, confirmación explícita mostrando los metros.
      if (gpsAcc == null || gpsAcc > objetivo) {
        const accTxt = gpsAcc == null ? 'desconocida' : `±${gpsAcc.toFixed(1)} m`;
        const goOn = await pixModal.confirm(
          'Precisión GPS baja',
          `Precisión actual: ${accTxt} (pedida: ${objetivo} m). ¿Guardar la muestra con esta precisión?`,
          { confirmText: 'Guardar igual', confirmColor: 'var(--warning, #f59e0b)', cancelText: 'Esperar GPS' }
        );
        if (!goOn) {
          if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Guardar Muestra'; }
          return;
        }
        gpsMethod += '_lowacc';
      }
    }

    // For submuestras: inherit sampleType and collector from last principal
    const effectiveType = isSubmuestra ? (await pixDB.getSetting('lastSampleType') || sampleType) : sampleType;
    const effectiveCollector = isSubmuestra ? (await pixDB.getSetting('collectorName') || collector) : collector;

    // 1.2 FIX: Validate coordinates before save
    if (!isFinite(gpsLat) || !isFinite(gpsLng) || Math.abs(gpsLat) > 90 || Math.abs(gpsLng) > 180) {
      this.toast('Coordenadas GPS inválidas. Espera señal estable.', 'error');
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Guardar Muestra'; }
      return;
    }

    // Capture native GNSS metadata at moment of collection (Level 2)
    const gnssSnap = gpsNav.getGNSSDisplayInfo();
    const gnssMetadata = gnssSnap.available ? {
      usedSats: gnssSnap.usedSats,
      totalSats: gnssSnap.totalSats,
      hdop: gnssSnap.hdop,
      fixType: gnssSnap.fixType,
      hasDualFreq: gnssSnap.hasDualFreq,
      avgCn0: gnssSnap.avgCn0,
      constellations: gnssSnap.constellationText
    } : null;

    const sample = {
      pointId: this.currentPoint.id,
      fieldId: this.currentField.id,
      pointName: this.currentPoint.name,
      pointType: isSubmuestra ? 'submuestra' : 'principal',
      zona: this._detectZone(this.currentPoint),
      lat: gpsLat,
      lng: gpsLng,
      accuracy: gpsAcc,
      gpsMethod: gpsMethod,
      gpsDetail: gpsDetail,
      plannedLat: this.currentPoint.lat,
      plannedLng: this.currentPoint.lng,
      distToPlanned: gpsFix ? Math.round(gpsNav.distanceTo(gpsLat, gpsLng, this.currentPoint.lat, this.currentPoint.lng) * 10) / 10 : null,
      positionSource: positionSource, // 'gps' | 'planned' (sin fix → coordenada planificada)
      gpsFix: gpsFix,                 // false = la coordenada NO proviene del receptor
      gnss: gnssMetadata,
      depth: depth,
      sampleType: effectiveType,
      barcode: this.collectForm.barcode,
      ibraSampleId: ibraData?.sampleId || null,
      ibraLabOrder: ibraData?.labOrder || null,
      ibraSource: ibraData?.source || null,
      ibraRaw: ibraData?.raw || null,
      collector: effectiveCollector,
      userId: pixAuth.getUserId(),
      notes: notes,
      photo: this.collectForm.photo,
      collectedAt: new Date().toISOString(),
      synced: 0
    };

    // 1.1 FIX: Atomic save — sample + point status in ONE IndexedDB transaction
    // If crash occurs, both roll back (no orphaned samples)
    try {
      this.currentPoint.status = 'collected';
      await pixDB.saveSampleAtomic(sample, this.currentPoint);
      pixMap.updatePointStatus(this.currentPoint.id, 'collected');
    } catch (e) {
      this.currentPoint.status = 'pending'; // rollback in-memory
      console.error('Error saving sample:', e);
      this.toast('Error guardando muestra: ' + e.message, 'error');
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Guardar Muestra'; }
      return;
    }

    // Haptic feedback — confirms save in noisy field environments
    if (navigator.vibrate) navigator.vibrate([100, 50, 100]);

    this.closeCollectForm();
    this.toast(`${isSubmuestra ? 'Submuestra' : 'Muestra'} guardada: ${escH(this.currentPoint.name)}`, 'success');

    // Auto-update cloud order status: asignada → en_progreso on first sample
    this._autoUpdateOrderStatus(this.currentField.id, 'en_progreso').catch(() => {});

    // ═══ AUTO-COMPLETE: check if ALL points in field are done ═══
    this._checkAndCompleteOrder(this.currentField).catch(e =>
      console.warn('[App] Auto-complete check:', e.message));

    // v3.17.3 FIX: push the new sample to Supabase so the supervisor
    // dashboard reflects field progress in (near) real-time. Debounced 3s
    // so rapid saves don't spam the network. Silent failure when offline —
    // the existing online-event auto-sync (5s debounce) will catch up.
    this._triggerCloudSyncDebounced();

    // Check if current zone is complete → show QR modal only on principal point
    const currentZone = this._detectZone(this.currentPoint);
    const zoneComplete = await this._checkZoneComplete(currentZone);
    const isPrincipal = this._detectPointType(this.currentPoint) === 'principal';

    if (zoneComplete) {
      if (isPrincipal) {
        // Principal point completed the zone → show QR IBRA modal
        this._openZoneCompleteModal(currentZone);
      } else {
        // Zone complete on sub-sample → skip QR, advance directly
        this.nextZone();
      }
    } else {
      // Navigate to next point in same zone (principal first, then subs in order)
      this.nextPoint();
    }
  }

  // ===== IMPORT FROM DRIVE =====
  async showImportModal() {
    if (!driveSync.isAuthenticated()) {
      const clientId = await pixDB.getSetting('driveClientId');
      if (!clientId) {
        this.toast('Configurá Google Drive en Ajustes primero', 'warning');
        this.showView('settings');
        return;
      }
      try {
        this._pendingDriveImport = true; // Flag: auto-reopen modal after auth callback
        await driveSync.init(clientId);
        await driveSync.authenticate();
        this.toast('Autenticando con Google Drive...', '');
        // In APK: Chrome Custom Tabs opens, token returns via drive-authenticated event
        // In Web: GIS popup opens, token returns via callback → drive-authenticated event
        return;
      } catch (e) {
        this._pendingDriveImport = false;
        this.toast('Error de autenticación: ' + e.message, 'error');
        return;
      }
    }

    document.getElementById('importModal').classList.add('active');
    document.getElementById('importFileList').innerHTML = '<p style="text-align:center;color:var(--text-muted)">Cargando archivos...</p>';

    try {
      const files = await driveSync.listImportableFiles();
      if (files.length === 0) {
        document.getElementById('importFileList').innerHTML = `
          <div class="empty-state" style="padding:24px">
            <p>No hay archivos en la carpeta "PIX Muestreo" de Drive.<br>
            Sube archivos GeoJSON, KML o CSV con tus mapas y puntos.</p>
          </div>`;
        return;
      }

      let html = '';
      for (const f of files) {
        const ext = f.name.split('.').pop().toUpperCase();
        html += `
          <div class="file-list-item" data-fid="${escH(f.id)}" data-fname="${escH(f.name)}" onclick="app.importFile(this.dataset.fid, this.dataset.fname)">
            <div class="file-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/></svg>
            </div>
            <div class="file-info">
              <div class="file-name">${escH(f.name)}</div>
              <div class="file-meta">${ext} · ${new Date(f.modifiedTime).toLocaleDateString()}</div>
            </div>
          </div>`;
      }
      document.getElementById('importFileList').innerHTML = html;
    } catch (e) {
      document.getElementById('importFileList').innerHTML = `<p style="color:var(--danger);text-align:center">${escH(e.message)}</p>`;
    }
  }

  closeImportModal() {
    document.getElementById('importModal').classList.remove('active');
  }

  async importFile(fileId, fileName) {
    this.toast('Importando ' + fileName + '...', '');
    try {
      const geojson = await driveSync.importGeoFile(fileId, fileName);
      await this.processGeoJSON(geojson, fileName);
      this.closeImportModal();
      this.loadProjects();
      this.toast('Importado: ' + fileName, 'success');
    } catch (e) {
      this.toast('Error: ' + e.message, 'error');
    }
  }

  // Import from local file (supports GeoJSON, KML, CSV, and Project JSON)
  async importLocalFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.geojson,.json,.kml,.kmz,.csv';

    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      const text = await file.text();

      try {
        // Check if this is a PIX project JSON file (has project + lotes structure)
        if (file.name.endsWith('.json')) {
          const parsed = JSON.parse(text);
          if (parsed.project && parsed.lotes && Array.isArray(parsed.lotes)) {
            await this.importProjectJSON(parsed);
            this.loadProjects();
            this.toast(`Proyecto importado: ${parsed.project.name} (${parsed.lotes.length} lotes)`, 'success');
            this.showView('map');
            await this._autoOpenFirstField();
            return;
          }
          // Not a project JSON, fall through to GeoJSON processing
          await this.processGeoJSON(parsed, file.name);
          this.loadProjects();
          this.toast('Importado: ' + file.name, 'success');
          this.showView('map');
          await this._autoOpenFirstField();
          return;
        }

        let geojson;
        if (file.name.endsWith('.kml')) {
          geojson = driveSync._parseKML(text);
        } else if (file.name.endsWith('.csv')) {
          geojson = driveSync._parseCSV(text);
        } else {
          geojson = JSON.parse(text);
        }

        await this.processGeoJSON(geojson, file.name);
        this.loadProjects();
        this.toast('Importado: ' + file.name, 'success');
        this.showView('map');
        await this._autoOpenFirstField();
      } catch (err) {
        this.toast('Error al importar: ' + err.message, 'error');
      }
    };
    input.click();
  }

  // ===== RECEIVE FILE FROM ANDROID INTENT (WhatsApp, file manager, etc.) =====
  // Called by native Android via evaluateJavascript when user opens a .json/.geojson
  // from WhatsApp, email, file manager, or any app that shares files.
  async receiveFileFromIntent(filename, content) {
    console.log('[App] receiveFileFromIntent:', filename, '(' + content.length + ' chars)');
    this.toast('Recibiendo: ' + filename + '...', '');

    // Wait for DB to be ready (cold start: intent may arrive before init completes)
    if (!pixDB.db) {
      console.log('[App] DB not ready, polling...');
      let dbRetries = 0;
      while (!pixDB.db && dbRetries < 10) {
        await new Promise(r => setTimeout(r, 500));
        dbRetries++;
      }
      if (!pixDB.db) {
        this.toast('Error: base de datos no disponible', 'error');
        return;
      }
    }

    try {
      const lowerName = (filename || '').toLowerCase();
      const trimmed = content.trim();
      if (!trimmed) {
        this.toast('Archivo vacio: ' + filename, 'error');
        return;
      }

      // KML files (XML-based)
      if (lowerName.endsWith('.kml') || (trimmed.startsWith('<?xml') && trimmed.includes('<kml'))) {
        const geojson = driveSync._parseKML(trimmed);
        await this.processGeoJSON(geojson, filename);
        await this.loadProjects();
        this.toast('Mapa KML importado: ' + filename, 'success');
        await this._autoOpenFirstField();
        this.showView('map');
        return;
      }

      // CSV files
      if (lowerName.endsWith('.csv')) {
        const geojson = driveSync._parseCSV(trimmed);
        await this.processGeoJSON(geojson, filename);
        await this.loadProjects();
        this.toast('Puntos CSV importados: ' + filename, 'success');
        await this._autoOpenFirstField();
        this.showView('map');
        return;
      }

      // JSON-based formats (GeoJSON, Project JSON, Backup)
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch (parseErr) {
        console.error('[App] JSON parse error:', parseErr);
        this.toast('Error: archivo no es JSON valido', 'error');
        return;
      }

      // Check if this is a PIX project JSON (has project + lotes structure)
      if (parsed.project && parsed.lotes && Array.isArray(parsed.lotes)) {
        await this.importProjectJSON(parsed);
        await this.loadProjects();
        this.toast(`Proyecto importado: ${parsed.project.name} (${parsed.lotes.length} lotes)`, 'success');
        await this._autoOpenFirstField();
        this.showView('map');
        return;
      }

      // Check if it's a PIX backup JSON (has app + projects + fields + points)
      if (parsed.app === 'PIX Muestreo' && parsed.projects) {
        await this._restoreBackup(parsed);
        await this.loadProjects();
        this.toast('Backup restaurado: ' + (parsed.projects.length || 0) + ' proyectos', 'success');
        await this._autoOpenFirstField();
        this.showView('map');
        return;
      }

      // Standard GeoJSON (FeatureCollection, Feature, or geometry)
      if (parsed.type === 'FeatureCollection' || parsed.type === 'Feature'
          || parsed.type === 'Polygon' || parsed.type === 'MultiPolygon' || parsed.type === 'Point') {
        await this.processGeoJSON(parsed, filename);
        await this.loadProjects();
        this.toast('Mapa guardado en proyecto: ' + filename, 'success');
        await this._autoOpenFirstField();
        this.showView('map');
        return;
      }

      // Unknown JSON structure — log keys for debugging
      const keys = Object.keys(parsed).join(', ');
      console.warn('[App] Unknown JSON structure, keys:', keys);
      this.toast('Archivo no reconocido (keys: ' + keys + '). Soporta: GeoJSON, KML, CSV, proyecto PIX.', 'error');

    } catch (err) {
      console.error('[App] receiveFileFromIntent error:', err);
      this.toast('Error al abrir archivo: ' + err.message, 'error');
    }
  }

  // Restore a full PIX Muestreo backup (from exportLocalBackup)
  async _restoreBackup(data) {
    // Import projects
    if (data.projects) {
      for (const p of data.projects) {
        const existing = await pixDB.get('projects', p.id);
        if (!existing) await pixDB.add('projects', p);
      }
    }
    // Import fields
    if (data.fields) {
      for (const f of data.fields) {
        const existing = await pixDB.get('fields', f.id);
        if (!existing) await pixDB.add('fields', f);
      }
    }
    // Import points
    if (data.points) {
      for (const pt of data.points) {
        const existing = await pixDB.get('points', pt.id);
        if (!existing) await pixDB.add('points', pt);
      }
    }
    // Import samples
    if (data.samples) {
      for (const s of data.samples) {
        const existing = await pixDB.get('samples', s.id);
        if (!existing) await pixDB.add('samples', s);
      }
    }
    // Import tracks
    if (data.tracks) {
      for (const t of data.tracks) {
        const existing = await pixDB.get('tracks', t.id);
        if (!existing) await pixDB.add('tracks', t);
      }
    }
  }

  // After import: auto-open the most recent field on the map
  async _autoOpenFirstField() {
    try {
      const projects = await pixDB.getAll('projects');
      if (projects.length === 0) return;
      // Get latest project (highest id)
      const latest = projects.reduce((a, b) => (a.id > b.id ? a : b));
      const fields = await pixDB.getAllByIndex('fields', 'projectId', latest.id);
      if (fields.length > 0) {
        this.currentProject = latest;
        await this.openField(fields[0].id);
      }
    } catch (e) {
      console.warn('[App] Auto-open field failed:', e.message);
    }
  }

  // ===== IMPORT PROJECT JSON =====
  // Imports a consolidated project JSON (from convert_project.py)
  // Creates a project with all lotes as fields, each with zonas and puntos
  async importProjectJSON(data) {
    const proj = data.project;

    // Create the project entry
    const projectId = await pixDB.add('projects', {
      name: proj.name,
      client: proj.client || '',
      source: 'proyecto_hacienda.json',
      totalLotes: proj.totalLotes,
      totalPoints: proj.totalPoints,
      importDate: proj.date || new Date().toISOString().slice(0, 10)
    });

    let totalPointsImported = 0;

    // Create a field for each lote
    for (const lote of data.lotes) {
      // Store zonas as the field boundary (FeatureCollection of zone polygons)
      const boundary = (lote.zonas && lote.zonas.features && lote.zonas.features.length > 0)
        ? lote.zonas
        : null;

      const fieldId = await pixDB.add('fields', {
        projectId: projectId,
        name: lote.name || lote.id,
        loteId: lote.id,
        area: lote.area_ha || null,
        boundary: boundary,
        // Store zone metadata for color-coding
        zonasMetadata: this._extractZonasMetadata(lote.zonas)
      });

      // Create points for this lote
      if (lote.puntos && Array.isArray(lote.puntos)) {
        for (const punto of lote.puntos) {
          await pixDB.add('points', {
            fieldId: fieldId,
            name: punto.id || punto.name || '',
            lat: punto.lat,
            lng: punto.lng,
            zona: punto.zona,
            tipo: punto.tipo || 'principal',
            status: (punto.status === 'pendiente' || punto.status === 'pending') ? 'pending' : punto.status,
            properties: {
              zona: punto.zona,
              tipo: punto.tipo
            }
          });
          totalPointsImported++;
        }
      }
    }

    console.log(`[PIX] Proyecto importado: ${proj.name}, ${data.lotes.length} lotes, ${totalPointsImported} puntos`);
  }

  // Extract zone class info from zonas features for color coding
  _extractZonasMetadata(zonas) {
    if (!zonas || !zonas.features) return [];
    return zonas.features.map((f, idx) => {
      const props = f.properties || {};
      // Try common property names for zone class
      const clase = props.clase || props.class || props.Clase || props.CLASS
        || props.categoria || props.zona || props.Zona || '';
      return {
        index: idx,
        clase: clase,
        name: props.name || props.Name || props.nombre || `Zona ${idx + 1}`,
        properties: props
      };
    });
  }

  // Process imported GeoJSON into projects/fields/points
  async processGeoJSON(geojson, sourceName) {
    const projectName = sourceName.replace(/\.\w+$/, '').replace(/[_-]/g, ' ');

    // Normalize bare geometries into FeatureCollection
    if (geojson.type === 'Polygon' || geojson.type === 'MultiPolygon' || geojson.type === 'Point' || geojson.type === 'LineString') {
      geojson = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: geojson, properties: {} }] };
    } else if (geojson.type === 'Feature') {
      geojson = { type: 'FeatureCollection', features: [geojson] };
    } else if (geojson.type === 'GeometryCollection' && geojson.geometries) {
      geojson = { type: 'FeatureCollection', features: geojson.geometries.map(g => ({ type: 'Feature', geometry: g, properties: {} })) };
    }

    // Duplicate detection — check if project with same name+source already exists
    const existingProjects = await pixDB.getAll('projects');
    const duplicate = existingProjects.find(p => p.name === projectName && p.source === sourceName);
    if (duplicate) {
      const replace = await pixModal.confirm('Proyecto duplicado',
        `"${projectName}" ya existe. ¿Desea reemplazarlo?`,
        { confirmText: 'Reemplazar', confirmColor: '#FF9800' });
      if (!replace) return;
      // Delete old project before re-importing
      await this.deleteProjectSilent(duplicate.id);
    }

    // Create project
    const projectId = await pixDB.add('projects', {
      name: projectName,
      client: '',
      source: sourceName
    });

    // Separate polygons (fields) and points
    const polygons = [];
    const points = [];

    const features = geojson.features || [];

    features.forEach(f => {
      if (!f.geometry || !f.geometry.coordinates) return;
      if (f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon') {
        polygons.push(f);
      } else if (f.geometry.type === 'Point') {
        // Validate coordinates exist and are valid numbers
        const c = f.geometry.coordinates;
        if (!c || c.length < 2 || !isFinite(c[0]) || !isFinite(c[1])) return;
        points.push(f);
      }
    });

    // Detect management zones: polygons with 'zona' property → merge into 1 field
    const hasZonas = polygons.length > 1 && polygons.some(p => p.properties?.zona != null || p.properties?.zone != null);

    if (hasZonas) {
      // MANAGEMENT ZONES MODE: 1 field with colored zones + all points
      try {
        const totalArea = polygons.reduce((s, p) => s + this.calculateArea(p.geometry), 0);
        const zonasMetadata = polygons.map((p, i) => ({
          name: p.properties?.name || p.properties?.Name || `Zona ${i + 1}`,
          clase: p.properties?.clase || p.properties?.class || '',
          zona: p.properties?.zona ?? p.properties?.zone ?? (i + 1),
          color: p.properties?.color || p.properties?.fill || null
        }));

        const fieldId = await pixDB.add('fields', {
          projectId,
          name: projectName,
          area: totalArea,
          boundary: { type: 'FeatureCollection', features: polygons },
          zonasMetadata: zonasMetadata,
          zones: polygons.length
        });

        // All points go to this single field
        for (let j = 0; j < points.length; j++) {
          const pt = points[j];
          await pixDB.add('points', {
            fieldId,
            name: pt.properties?.name || pt.properties?.Name || pt.properties?.id || `P${j + 1}`,
            lat: pt.geometry.coordinates[1],
            lng: pt.geometry.coordinates[0],
            zona: pt.properties?.zona ?? pt.properties?.zone ?? 1,
            status: 'pending',
            properties: pt.properties
          });
        }
      } catch (e) {
        console.error('Error importing management zones:', e);
      }
    } else if (polygons.length > 0) {
      // SEPARATE FIELDS MODE: each polygon is its own field
      const assignedPointIndices = new Set();
      for (let i = 0; i < polygons.length; i++) {
        const poly = polygons[i];
        const fieldName = poly.properties?.name || poly.properties?.Name || `Campo ${i + 1}`;
        const area = this.calculateArea(poly.geometry);

        try {
          const fieldId = await pixDB.add('fields', {
            projectId,
            name: fieldName,
            area: area,
            boundary: { type: 'FeatureCollection', features: [poly] }
          });

          let fieldPoints;
          if (polygons.length === 1) {
            fieldPoints = points.map((p, idx) => ({ ...p, _idx: idx }));
          } else {
            const polyZona = poly.properties?.zona ?? poly.properties?.zone ?? null;
            fieldPoints = points
              .map((p, idx) => ({ ...p, _idx: idx }))
              .filter(p => {
                if (assignedPointIndices.has(p._idx)) return false;
                const ptZona = p.properties?.zona ?? p.properties?.zone ?? null;
                if (polyZona != null && ptZona != null) return String(ptZona) === String(polyZona);
                return this.pointInPolygon(p.geometry.coordinates, poly.geometry);
              });
          }

          for (let j = 0; j < fieldPoints.length; j++) {
            const pt = fieldPoints[j];
            assignedPointIndices.add(pt._idx);
            await pixDB.add('points', {
              fieldId,
              name: pt.properties?.name || pt.properties?.Name || pt.properties?.id || `P${j + 1}`,
              lat: pt.geometry.coordinates[1],
              lng: pt.geometry.coordinates[0],
              status: 'pending',
              properties: pt.properties
            });
          }
        } catch (e) {
          console.error(`Error importing field ${fieldName}:`, e);
        }
      }
    } else if (points.length > 0) {
      // No polygons, create a single field from points
      try {
        const fieldId = await pixDB.add('fields', {
          projectId,
          name: projectName,
          area: null,
          boundary: null
        });

        for (let j = 0; j < points.length; j++) {
          const pt = points[j];
          await pixDB.add('points', {
            fieldId,
            name: pt.properties?.name || pt.properties?.Name || pt.properties?.id || `P${j + 1}`,
            lat: pt.geometry.coordinates[1],
            lng: pt.geometry.coordinates[0],
            status: 'pending',
            properties: pt.properties
          });
        }
      } catch (e) {
        console.error('Error importing points:', e);
      }
    }

    // 3.2 FIX: Post-import zone validation — detect misassignments
    await this._validateImportedZones(projectId, projectName);
  }

  // 3.2: Validate zone structure after GeoJSON import
  async _validateImportedZones(projectId, projectName) {
    const fields = await pixDB.getAllByIndex('fields', 'projectId', projectId);
    let totalPoints = 0;
    let zoneWarnings = [];

    for (const field of fields) {
      const points = await pixDB.getAllByIndex('points', 'fieldId', field.id);
      totalPoints += points.length;
      if (points.length === 0) continue;

      // Check zone distribution
      const zones = {};
      for (const p of points) {
        const z = this._detectZone(p);
        if (!zones[z]) zones[z] = { principals: 0, subs: 0 };
        if (this._detectPointType(p) === 'principal') zones[z].principals++;
        else zones[z].subs++;
      }

      const zoneKeys = Object.keys(zones);
      // Warning: all points in zone 1 (likely failed detection)
      if (zoneKeys.length === 1 && zoneKeys[0] == 1 && points.length > 3) {
        zoneWarnings.push(`${field.name}: todos los ${points.length} puntos en Zona 1 — verifica nomenclatura`);
      }
      // Warning: zone without principal
      for (const [z, counts] of Object.entries(zones)) {
        if (counts.principals === 0 && counts.subs > 0) {
          zoneWarnings.push(`${field.name}: Zona ${z} sin punto principal (${counts.subs} sub)`);
        }
      }
    }

    // Show validation summary
    if (zoneWarnings.length > 0) {
      console.warn('[Import] Zone warnings:', zoneWarnings);
      this.toast(`Importado ${totalPoints} puntos. Atención: ${zoneWarnings[0]}`, 'warning');
    } else if (totalPoints > 0) {
      this.toast(`Importado: ${projectName} (${totalPoints} puntos)`, 'success');
    } else {
      this.toast(`Importado: ${projectName} (solo polígonos, sin puntos)`, 'info');
    }
  }

  // M9 FIX: Calculate polygon area — handles MultiPolygon + holes correctly
  calculateArea(geometry) {
    // Get all polygon rings (MultiPolygon may have multiple polygons)
    const polygonRings = geometry.type === 'MultiPolygon'
      ? geometry.coordinates.map(poly => poly) // each poly = [outerRing, ...holes]
      : [geometry.coordinates]; // single polygon = [outerRing, ...holes]

    let totalArea = 0;

    for (const rings of polygonRings) {
      const outerRing = rings[0];
      if (!outerRing || outerRing.length < 3) continue;

      // Calculate outer ring area
      totalArea += this._ringArea(outerRing);

      // Subtract hole areas
      for (let h = 1; h < rings.length; h++) {
        if (rings[h] && rings[h].length >= 3) {
          totalArea -= this._ringArea(rings[h]);
        }
      }
    }

    return Math.abs(totalArea);
  }

  // Helper: Shoelace area of a coordinate ring in hectares
  _ringArea(coords) {
    if (!coords || coords.length < 3) return 0;
    const latMid = coords.reduce((s, c) => s + c[1], 0) / coords.length;
    const mPerDegLat = 111320;
    const mPerDegLng = 111320 * Math.cos(latMid * Math.PI / 180);

    let area = 0;
    for (let i = 0; i < coords.length - 1; i++) {
      const x1 = coords[i][0] * mPerDegLng, y1 = coords[i][1] * mPerDegLat;
      const x2 = coords[i + 1][0] * mPerDegLng, y2 = coords[i + 1][1] * mPerDegLat;
      area += x1 * y2 - x2 * y1;
    }
    return Math.abs(area / 2) / 10000; // m² → hectares
  }

  // Point in polygon test — handles MultiPolygon
  pointInPolygon(point, polygon) {
    const [x, y] = point;
    // Get all outer rings to test against
    const outerRings = polygon.type === 'MultiPolygon'
      ? polygon.coordinates.map(poly => poly[0])
      : [polygon.coordinates[0]];

    for (const coords of outerRings) {
      if (!coords || coords.length < 3) continue;
      let inside = false;
      for (let i = 0, j = coords.length - 1; i < coords.length; j = i++) {
        const [xi, yi] = coords[i];
        const [xj, yj] = coords[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
      if (inside) return true;
    }
    return false;
  }

  // ===== SYNC =====
  async updateSyncStats() {
    const allSamples = await pixDB.getAll('samples');
    const unsynced = allSamples.filter(s => s.synced === 0);
    const synced = allSamples.filter(s => s.synced === 1);

    document.getElementById('syncPending').textContent = unsynced.length;
    document.getElementById('syncCompleted').textContent = synced.length;
    document.getElementById('syncTotal').textContent = allSamples.length;

    const projects = await pixDB.getAll('projects');
    document.getElementById('syncProjects').textContent = projects.length;

    // v3.17: update the live status card (online/offline, last sync, stale)
    this._updateSyncStatusCard(unsynced.length).catch(() => {});
  }

  // v3.17: small live-updating card that shows at a glance:
  //   • connection state (green dot online / red offline)
  //   • how long since last successful cloud sync
  //   • N pending unsynced samples
  //   • warning if offline > 24h (data may be stale)
  async _updateSyncStatusCard(pendingCount) {
    const dot = document.getElementById('syncStatusDot');
    const conn = document.getElementById('syncStatusConn');
    const lastLbl = document.getElementById('syncStatusLastSync');
    const pendNum = document.getElementById('syncStatusPendingNum');
    const staleWarn = document.getElementById('syncStaleWarn');
    if (!dot || !conn || !lastLbl || !pendNum) return;

    const online = navigator.onLine;
    dot.style.background = online ? '#22c55e' : '#ef4444';
    dot.style.color = online ? '#22c55e' : '#ef4444';
    conn.textContent = online ? 'En línea' : 'Sin conexión';
    conn.style.color = online ? '#cbd5e1' : '#fca5a5';

    pendNum.textContent = String(pendingCount || 0);
    pendNum.style.color = pendingCount > 0 ? '#fbbf24' : 'var(--accent)';

    let lastISO = null;
    try { lastISO = await pixDB.getSetting('cloud_last_sync_at'); } catch (_) {}
    if (!lastISO) {
      lastLbl.textContent = 'Sin sincronizar aún';
      if (staleWarn) staleWarn.style.display = online ? 'none' : 'block';
      return;
    }
    const lastMs = Date.parse(lastISO);
    const ageMs = Date.now() - lastMs;
    const mins = Math.floor(ageMs / 60000);
    let txt;
    if (mins < 1) txt = 'hace unos segundos';
    else if (mins < 60) txt = `hace ${mins} min`;
    else if (mins < 1440) txt = `hace ${Math.floor(mins / 60)} h`;
    else txt = `hace ${Math.floor(mins / 1440)} días`;
    lastLbl.textContent = `Última sincronización: ${txt}`;

    // Show stale warning if last sync > 24h AND there's pending data OR we're offline
    if (staleWarn) {
      const stale = ageMs > 24 * 3600 * 1000;
      staleWarn.style.display = stale ? 'block' : 'none';
    }

    // v3.17.5 / P1-1: stuck-fields banner — shown only when one or more
    // fields hit the retry counter ceiling (MAX_FIELD_SYNC_ATTEMPTS).
    try {
      const stuckWarn = document.getElementById('syncStuckWarn');
      const stuckCountEl = document.getElementById('syncStuckCount');
      if (stuckWarn && stuckCountEl && pixCloud && typeof pixCloud.getStuckFieldCount === 'function') {
        const stuck = await pixCloud.getStuckFieldCount();
        if (stuck > 0) {
          stuckCountEl.textContent = String(stuck);
          stuckWarn.style.display = 'block';
        } else {
          stuckWarn.style.display = 'none';
        }
      }
    } catch (_) { /* non-fatal */ }
  }

  // v3.17.5 / P1-1: clear all retry counters and immediately attempt a fresh
  // sync. Wired to the "Reintentar fallidos" button in the sync view.
  async resetStuckFields() {
    if (!pixCloud || typeof pixCloud.resetFailureCounters !== 'function') return;
    try {
      const cleared = await pixCloud.resetFailureCounters();
      this.toast(`✅ ${cleared} contador(es) de fallo reiniciado(s) — sincronizando...`, 'success', 4000);
      this.addSyncLog && this.addSyncLog(`🔄 Reintento manual: ${cleared} campo(s) liberado(s)`);
      // Hide banner immediately; updateSyncStats will redraw if needed.
      const stuckWarn = document.getElementById('syncStuckWarn');
      if (stuckWarn) stuckWarn.style.display = 'none';
      // Trigger a fresh sync. _runAutoSync is mutex-guarded.
      this._runAutoSync().catch(e => console.warn('[Sync] resetStuckFields → autoSync failed:', e.message));
    } catch (e) {
      console.warn('[App] resetStuckFields error:', e.message);
      this.toast('No se pudo reiniciar los contadores: ' + (e.message || 'error desconocido'), 'error');
    }
  }

  async syncToDrive() {
    const btn = document.getElementById('syncBtn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-6.219-8.56"/></svg> Sincronizando...';
    }

    // Show pending count for user feedback
    const allSamples = await pixDB.getAll('samples');
    const pending = allSamples.filter(s => s.synced === 0).length;
    this.addSyncLog(`Iniciando sincronización... (${allSamples.length} muestras, ${pending} pendientes)`);

    if (allSamples.length === 0) {
      this.addSyncLog('⚠ No hay muestras guardadas en el dispositivo');
      this.toast('No hay muestras guardadas. Recolecta muestras primero.', 'warning');
    }

    let driveSynced = false;
    let cloudSynced = false;

    // 1) Cloud sync — ALWAYS runs first (lighter, no OAuth needed)
    if (pixCloud.isEnabled()) {
      try {
        if (btn) btn.innerHTML = '<svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-6.219-8.56"/></svg> Cloud...';
        const cloudResult = await pixCloud.syncAll();
        this.addSyncLog(`☁ ${cloudResult.synced}/${cloudResult.total} campos sincronizados a Cloud`);
        if (cloudResult.synced > 0) cloudSynced = true;
        if (cloudResult.lastError) this.addSyncLog(`⚠ ${cloudResult.lastError}`);
      } catch (ce) {
        this.addSyncLog(`☁ Cloud error: ${ce.message}`);
      }
      // Sync credentials FIRST (corrects collectorName), THEN pull orders (matches by name)
      try { await this._syncCloudCredentials(); } catch (e) { console.warn('[Sync] credentials:', e.message); this.toast('Sync credenciales: ' + (e.message || 'error'), 'warning'); }
      try { await this._pullCloudOrders(); } catch (e) { console.warn('[Sync] pullOrders:', e.message); this.toast('Sync ordenes: ' + (e.message || 'error'), 'warning'); }
      try { await this._registerDevice(); } catch (e) { console.warn('[Sync] registerDevice:', e.message); }
      try { await this._syncBoundariesToCloud(); } catch (e) { console.warn('[Sync] boundaries:', e.message); this.toast('Sync limites: ' + (e.message || 'error'), 'warning'); }

      // NOTA (fix pérdida silenciosa de archivos): antes acá se marcaban TODOS
      // los `files` como sincronizados tras pixCloud.syncAll(), pero cloud.js
      // NO sube archivos (solo muestras/campos) y db.js._pruneSyncedFiles()
      // borra a los 7 días todo lo que tenga synced=1 → los respaldos internos
      // (reportes, exports) desaparecían sin haber salido nunca del teléfono.
      // Un archivo solo debe marcarse sincronizado (pixDB.markFileSynced) desde
      // el path que realmente lo sube (Drive). No re-agregar este bloque.
    }

    // 2) Drive sync — only if authenticated (requires Google OAuth)
    if (driveSync.isAuthenticated()) {
      try {
        const result = await driveSync.syncAll((done, total) => {
          const pct = Math.round((done / total) * 100);
          if (btn) btn.innerHTML = `<svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-6.219-8.56"/></svg> Drive ${done}/${total} (${pct}%)`;
        });
        this.addSyncLog(`✓ ${result.synced} muestras sincronizadas a Drive`);
        if (result.synced > 0) driveSynced = true;
      } catch (e) {
        this.addSyncLog(`✗ Drive: ${e.message}`);
        console.warn('[Sync] Drive error:', e.message);
      }
    } else {
      this.addSyncLog('📁 Drive: no conectado (solo Cloud)');
    }

    await pixDB.setSetting('lastSyncTime', String(Date.now()));

    // ═══ AUTO-COMPLETE ORDERS after sync: mark 100% done orders as completada ═══
    try {
      await this._autoCompleteFinishedOrders();
    } catch (e) { console.warn('[Sync] autoComplete:', e.message); }

    // Show summary toast
    if (cloudSynced || driveSynced) {
      this.toast('Sincronización completada', 'success');
    } else if (allSamples.length > 0 && pending === 0) {
      this.toast('Todas las muestras ya están sincronizadas', 'success');
    } else if (allSamples.length === 0) {
      // Already showed warning above
    } else {
      this.toast('Sync: revisa la conexión a internet', 'warning');
    }

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-6.219-8.56"/><path d="M21 3v9h-9"/></svg> Sincronizar Datos';
    }
    this.updateSyncStats();
  }

  // ===== CLOUD SYNC (Supabase) =====
  async syncToCloud() {
    if (!pixCloud.isEnabled()) {
      this.toast('Configura Cloud en Ajustes primero', 'warning');
      this.showView('settings');
      return;
    }

    const btn = document.getElementById('cloudSyncBtn');
    if (btn) { btn.disabled = true; btn.innerHTML = '<svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-6.219-8.56"/></svg> Sincronizando Cloud...'; }

    // v3.18.1: when the técnico explicitly hits "Sincronizar con Cloud",
    // wipe the per-field retry counter first. Otherwise a transient outage
    // (Supabase 5xx for a few minutes) can mark fields stuck after 8 auto-
    // attempts and then even the manual button silently skips them. Manual
    // sync is the user saying "try again now"; honor that.
    try {
      const stuck = await pixCloud.getStuckFieldCount();
      if (stuck > 0) {
        await pixCloud.resetFailureCounters();
        this.addSyncLog(`↺ Reseteados ${stuck} campo(s) bloqueados — reintentando todo`);
      }
    } catch (e) { console.warn('[Sync] reset counters failed:', e.message); }

    // Show pending count
    const allSamples = await pixDB.getAll('samples');
    this.addSyncLog(`☁ Cloud sync: ${allSamples.length} muestras en dispositivo`);

    if (allSamples.length === 0) {
      this.toast('No hay muestras guardadas. Recolecta primero.', 'warning');
      this.addSyncLog('⚠ No hay muestras — nada que sincronizar');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 10h-1.26A8 8 0 109 20h9a5 5 0 000-10z"/></svg> Sincronizar con Cloud';
      }
      return;
    }

    try {
      const result = await pixCloud.syncAll((done, total) => {
        if (btn) btn.innerHTML = `<svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-6.219-8.56"/></svg> Cloud ${done}/${total}`;
      });
      this.addSyncLog(`☁ ${result.synced}/${result.total} campos sincronizados a Cloud`);
      if (result.lastError) this.addSyncLog(`⚠ ${result.lastError}`);
      if (result.synced > 0) {
        this.toast(`${result.synced} campos subidos al Cloud`, 'success');
      } else if (result.total > 0) {
        this.toast('Error al subir campos — revisa el log', 'error');
      } else {
        this.toast('No hay campos con muestras para sincronizar', 'info');
      }

      // Sync credentials FIRST (corrects collectorName), THEN pull orders (matches by name)
      try { await this._syncCloudCredentials(); } catch (e) { console.warn('[Sync] credentials:', e.message); this.toast('Sync credenciales: ' + (e.message || 'error'), 'warning'); }
      try { await this._pullCloudOrders(); } catch (e) { console.warn('[Sync] pullOrders:', e.message); this.toast('Sync ordenes: ' + (e.message || 'error'), 'warning'); }
      try { await this._registerDevice(); } catch (e) { console.warn('[Sync] registerDevice:', e.message); }
      try { await this._syncBoundariesToCloud(); } catch (e) { console.warn('[Sync] boundaries:', e.message); this.toast('Sync limites: ' + (e.message || 'error'), 'warning'); }
      await pixDB.setSetting('lastSyncTime', String(Date.now()));
    } catch (e) {
      this.addSyncLog(`☁ Cloud error: ${e.message}`);
      this.toast('Error Cloud: ' + e.message, 'error');
    }

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 10h-1.26A8 8 0 109 20h9a5 5 0 000-10z"/></svg> Sincronizar con Cloud';
    }
  }

  async saveCloudSettings() {
    const url = document.getElementById('cloudUrl')?.value || '';
    const key = document.getElementById('cloudKey')?.value || '';

    if (!url.trim() || !key.trim()) {
      this.toast('Completa URL y Key de Supabase', 'warning');
      return;
    }

    await pixCloud.saveSettings(url, key);

    try {
      await pixCloud.testConnection();
      this.toast('Cloud conectado exitosamente', 'success');
      this._updateCloudStatus('connected');
      const cloudBtn = document.getElementById('cloudSyncBtn');
      if (cloudBtn) cloudBtn.style.display = '';
    } catch (e) {
      this.toast('Error conectando Cloud: ' + e.message, 'error');
      this._updateCloudStatus('error');
    }
  }

  _updateCloudStatus(state) {
    const el = document.getElementById('cloudStatus');
    if (!el) return;
    if (state === 'connected' || (pixCloud.isEnabled() && !state)) {
      el.innerHTML = '<span style="color:#22c55e">● Cloud activo</span>';
    } else if (state === 'error') {
      el.innerHTML = '<span style="color:#ef4444">✕ Error</span>';
    } else {
      el.innerHTML = '<span style="color:#ef4444">○ No config</span>';
    }
  }

  // Load cloud settings into Settings form
  async _loadCloudSettings() {
    const url = await pixDB.getSetting('cloud_url');
    const key = await pixDB.getSetting('cloud_key');
    const urlEl = document.getElementById('cloudUrl');
    const keyEl = document.getElementById('cloudKey');
    if (urlEl) urlEl.value = url || (typeof _CLOUD_DEFAULT_URL !== 'undefined' ? _CLOUD_DEFAULT_URL : '');
    if (keyEl) keyEl.value = key || (typeof _CLOUD_DEFAULT_KEY !== 'undefined' ? _CLOUD_DEFAULT_KEY : '');
  }

  // ═══════════════════════════════════════════════
  // MASTER KEY MANAGEMENT (admin only)
  // ═══════════════════════════════════════════════

  async saveMasterKey() {
    const newPass = document.getElementById('masterKeyNew')?.value || '';
    const confirm = document.getElementById('masterKeyConfirm')?.value || '';

    if (!newPass) {
      this.toast('Ingresa la nueva clave maestra', 'warning');
      return;
    }
    if (newPass.length < 6) {
      this.toast('La clave debe tener al menos 6 caracteres', 'warning');
      return;
    }
    if (newPass !== confirm) {
      this.toast('Las claves no coinciden', 'error');
      return;
    }

    try {
      await pixAuth.setMasterKey(newPass);
      document.getElementById('masterKeyNew').value = '';
      document.getElementById('masterKeyConfirm').value = '';
      this._loadMasterKeyStatus();
      this.toast('Clave maestra actualizada correctamente', 'success');
    } catch (e) {
      this.toast('Error: ' + e.message, 'error');
    }
  }

  _loadMasterKeyStatus() {
    const el = document.getElementById('masterKeyStatus');
    if (!el) return;
    if (pixAuth.hasMasterKey()) {
      el.innerHTML = '<span style="color:#22c55e">&#x1f512; Clave maestra configurada</span> — podes cambiarla abajo';
    } else {
      el.innerHTML = '<span style="color:#f59e0b">&#x26a0; Sin clave maestra</span> — configura una para acceso de emergencia';
    }
  }

  // Export all data as JSON (offline backup)
  async exportLocalBackup() {
    const data = {
      app: 'PIX Muestreo',
      exportDate: new Date().toISOString(),
      projects: await pixDB.getAll('projects'),
      fields: await pixDB.getAll('fields'),
      points: await pixDB.getAll('points'),
      // Clone samples to avoid mutating live IndexedDB references
      samples: (await pixDB.getAll('samples')).map(s => ({...s, photo: s.photo ? '(foto omitida)' : null})),
      tracks: await pixDB.getAll('tracks'),
      serviceOrders: await pixDB.getAll('serviceOrders')
      // Users excluded from backup for security (emails, credentials)
    };

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pix_muestreo_backup_${new Date().toISOString().slice(0,10)}.json`;
    a.click();
    URL.revokeObjectURL(url);

    this.toast('Backup descargado', 'success');
  }

  // ===== IBRA SETTINGS =====
  async saveIbraSetting(key, value) {
    await pixDB.setSetting('ibra_' + key, value);
  }

  async loadIbraSettings() {
    // Cadastro IBRA Megalab — Pixadvisor Agricultura de Precision
    const defaults = {
      solicitante: 'PIXADVISOR AGRICULTURA DE PRECISAO',
      responsavel: 'NILTON LUIZ CAMARGO',
      telefone: '43 999819554',
      cnpj: '41.196.481/0001-30',
      endereco: 'RUA ELIEZER MARTINS BANDEIRA 44',
      municipio: 'IBIPORA',
      uf: 'PR',
      cep: '86200536',
      email: 'nilton.camargo@pixadvisor.network, gis.agronomico@gmail.com'
    };
    const ibra = {};
    for (const [k, def] of Object.entries(defaults)) {
      ibra[k] = (await pixDB.getSetting('ibra_' + k)) || def;
      const el = document.getElementById('ibra' + k.charAt(0).toUpperCase() + k.slice(1));
      if (el) el.value = ibra[k];
    }
    return ibra;
  }

  // ===== FIELD REPORT — FICHA DE ENVIO IBRA =====
  async generateFieldReport() {
    if (!this.currentField && !this.currentProject) {
      this.toast('Abre un proyecto primero', 'warning');
      return;
    }

    // Load all data
    const ibra = await this.loadIbraSettings();
    const project = this.currentProject || (await pixDB.getAll('projects'))[0];
    if (!project) { this.toast('Sin proyecto para reportar', 'warning'); return; }

    const fields = await pixDB.getAllByIndex('fields', 'projectId', project.id);
    const allSamples = await pixDB.getAll('samples');
    const collector = await pixDB.getSetting('collectorName') || '';
    const today = new Date().toISOString().slice(0, 10);

    // Build zones data for each field
    let zonesHTML = '';
    let detailHTML = '';
    let totalMuestras = 0;
    let totalPuntos = 0;

    for (const field of fields) {
      const points = await pixDB.getAllByIndex('points', 'fieldId', field.id);
      const fieldSamples = allSamples.filter(s => s.fieldId === field.id);

      // Group by zone
      const zones = {};
      for (const p of points) {
        const z = this._detectZone(p);
        if (!zones[z]) zones[z] = { principal: null, subs: [], samples: [] };
        if (this._detectPointType(p) === 'principal') zones[z].principal = p;
        else zones[z].subs.push(p);
      }

      // Match samples to zones
      for (const s of fieldSamples) {
        const z = s.zona || 1;
        if (zones[z]) zones[z].samples.push(s);
      }

      const sortedZones = Object.keys(zones).sort((a, b) => { const na = parseFloat(a), nb = parseFloat(b); return (!isNaN(na) && !isNaN(nb)) ? na - nb : String(a).localeCompare(String(b)); });

      // Summary table
      zonesHTML += `
        <tr style="background:#e8f5e9"><td colspan="7" style="font-weight:700;padding:8px">
          ${escH(field.name)} — ${field.area ? field.area.toFixed(1) + ' ha' : ''}
        </td></tr>`;

      for (const zk of sortedZones) {
        const z = zones[zk];
        const clase = z.principal?.properties?.clase || field.zonasMetadata?.[zk - 1]?.clase || '';
        const qr = z.samples.find(s => s.zoneBarcode)?.zoneIbraSampleId || z.samples.find(s => s.zoneBarcode)?.zoneBarcode || '—';
        const depth = z.samples[0]?.depth || '0-20';
        const tipo = z.samples[0]?.sampleType || '—';
        const nPts = 1 + z.subs.length;
        totalMuestras++;
        totalPuntos += nPts;

        zonesHTML += `
          <tr>
            <td style="text-align:center;font-weight:600">${zk}</td>
            <td style="font-family:monospace;font-size:11px">${qr}</td>
            <td style="text-align:center"><span style="padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;color:#fff;background:${clase==='Alta'?'#4CAF50':clase==='Media'?'#FFC107':clase==='Baja'?'#F44336':'#607D8B'}">${clase || '—'}</span></td>
            <td style="text-align:center">${nPts}</td>
            <td style="text-align:center">${depth} cm</td>
            <td>${tipo}</td>
            <td style="text-align:center">${z.samples.length > 0 ? 'OK' : 'Pendiente'}</td>
          </tr>`;

        // Detail table
        detailHTML += `
          <div style="margin-bottom:20px">
            <h3 style="margin:0 0 6px;font-size:14px;color:#333;border-bottom:2px solid ${clase==='Alta'?'#4CAF50':clase==='Media'?'#FFC107':'#F44336'}; padding-bottom:4px">
              ${escH(field.name)} — Zona ${zk} (${escH(clase)}) — QR: ${escH(qr)}
            </h3>
            <table style="width:100%;border-collapse:collapse;font-size:11px">
              <tr style="background:#f5f5f5">
                <th style="padding:4px 6px;text-align:left;border:1px solid #ddd">Punto</th>
                <th style="padding:4px 6px;text-align:left;border:1px solid #ddd">Tipo</th>
                <th style="padding:4px 6px;text-align:right;border:1px solid #ddd">Latitud</th>
                <th style="padding:4px 6px;text-align:right;border:1px solid #ddd">Longitud</th>
                <th style="padding:4px 6px;text-align:center;border:1px solid #ddd">Prof.</th>
                <th style="padding:4px 6px;text-align:center;border:1px solid #ddd">Precision</th>
                <th style="padding:4px 6px;text-align:center;border:1px solid #ddd">Hora</th>
              </tr>`;

        // Principal first, then subs sorted
        const allZonePoints = [z.principal, ...z.subs.sort((a, b) => this._getSubOrder(a) - this._getSubOrder(b))].filter(Boolean);
        for (const p of allZonePoints) {
          const s = fieldSamples.find(s => s.pointId === p.id);
          const isPrin = this._detectPointType(p) === 'principal';
          const hora = s?.collectedAt ? new Date(s.collectedAt).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }) : '—';
          const acc = PixPrecision.texto(s);
          const lat = s?.lat || p.lat;
          const lng = s?.lng || p.lng;

          detailHTML += `
              <tr style="${isPrin ? 'background:#fff3e0;font-weight:600' : ''}">
                <td style="padding:3px 6px;border:1px solid #ddd">${p.name || p.id}</td>
                <td style="padding:3px 6px;border:1px solid #ddd">${isPrin ? 'Principal' : 'Sub'}</td>
                <td style="padding:3px 6px;border:1px solid #ddd;text-align:right;font-family:monospace">${lat.toFixed(6)}</td>
                <td style="padding:3px 6px;border:1px solid #ddd;text-align:right;font-family:monospace">${lng.toFixed(6)}</td>
                <td style="padding:3px 6px;border:1px solid #ddd;text-align:center">${s?.depth || '0-20'}</td>
                <td style="padding:3px 6px;border:1px solid #ddd;text-align:center">${acc}</td>
                <td style="padding:3px 6px;border:1px solid #ddd;text-align:center">${hora}</td>
              </tr>`;
        }
        detailHTML += '</table></div>';
      }
    }

    // Build full HTML report
    const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>Reporte de Campo — ${project.name}</title>
<style>
  @page { size: A4; margin: 15mm; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 13px; color: #333; margin: 0; padding: 20px; }
  .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #4CAF50; padding-bottom: 12px; margin-bottom: 16px; }
  .header h1 { font-size: 18px; margin: 0; color: #2E7D32; }
  .header .logo { font-size: 22px; font-weight: 800; color: #F44336; }
  .section { margin-bottom: 16px; }
  .section-title { font-size: 13px; font-weight: 700; color: #fff; background: #4CAF50; padding: 6px 12px; margin-bottom: 0; }
  .section-title.ibra { background: #F44336; }
  .info-grid { display: grid; grid-template-columns: 140px 1fr; gap: 0; border: 1px solid #ddd; }
  .info-grid .label { background: #f5f5f5; padding: 5px 10px; font-weight: 600; font-size: 11px; border-bottom: 1px solid #ddd; border-right: 1px solid #ddd; }
  .info-grid .value { padding: 5px 10px; font-size: 12px; border-bottom: 1px solid #ddd; }
  table { width: 100%; border-collapse: collapse; }
  th { background: #e8f5e9; padding: 6px 8px; text-align: left; font-size: 11px; border: 1px solid #ddd; }
  td { padding: 5px 8px; border: 1px solid #ddd; font-size: 12px; }
  .page-break { page-break-before: always; }
  .footer { margin-top: 24px; text-align: center; font-size: 10px; color: #999; border-top: 1px solid #eee; padding-top: 8px; }
  @media print { .no-print { display: none; } body { padding: 0; } }
</style>
</head>
<body>

<!-- PRINT BUTTON -->
<div class="no-print" style="text-align:center;margin-bottom:16px">
  <button onclick="window.print()" style="padding:12px 32px;background:#4CAF50;color:#fff;border:none;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer">
    Imprimir / Guardar como PDF
  </button>
</div>

<!-- PAGE 1: FICHA DE ENVIO -->
<div class="header">
  <div>
    <div class="logo">IBRA <span style="font-size:11px;color:#666;font-weight:400">megalab</span></div>
    <div style="font-size:10px;color:#888">FICHA PARA ENVIO DE AMOSTRAS</div>
  </div>
  <div style="text-align:right">
    <h1>PIX Muestreo</h1>
    <div style="font-size:10px;color:#888">Pixadvisor Agricultura de Precision</div>
  </div>
</div>

<div class="section">
  <div class="section-title ibra">1. SOLICITANTE (Cadastro IBRA)</div>
  <div class="info-grid">
    <div class="label">Solicitante</div><div class="value">${escH(ibra.solicitante)}</div>
    <div class="label">Responsavel</div><div class="value">${escH(ibra.responsavel)}</div>
    <div class="label">Telefone</div><div class="value">${escH(ibra.telefone)}</div>
    <div class="label">CPF/CNPJ</div><div class="value">${escH(ibra.cnpj)}</div>
    <div class="label">Endereco</div><div class="value">${escH(ibra.endereco)}</div>
    <div class="label">Municipio/UF</div><div class="value">${escH(ibra.municipio)} - ${escH(ibra.uf)} | CEP: ${escH(ibra.cep)}</div>
    <div class="label">E-mail laudos</div><div class="value">${escH(ibra.email)}</div>
  </div>
</div>

<div class="section">
  <div class="section-title">2. CLIENTE / PROPRIEDADE</div>
  <div class="info-grid">
    <div class="label">Cliente</div><div class="value" style="font-weight:700;font-size:14px">${escH(project.client || '—')}</div>
    <div class="label">Hacienda</div><div class="value" style="font-weight:700;font-size:14px">${escH(project.name)}</div>
    <div class="label">Campo/Lote</div><div class="value">${fields.map(f => escH(f.name) + (f.area ? ' (' + f.area.toFixed(1) + ' ha)' : '')).join(', ')}</div>
    <div class="label">Fecha colecta</div><div class="value">${today}</div>
    <div class="label">Tecnico</div><div class="value">${escH(collector)}</div>
    <div class="label">Total puntos GPS</div><div class="value">${totalPuntos} puntos georreferenciados</div>
  </div>
</div>

<div class="section">
  <div class="section-title">3. AMOSTRAS POR ZONA DE MANEJO</div>
  <table>
    <tr>
      <th style="text-align:center;width:40px">Zona</th>
      <th>QR IBRA</th>
      <th style="text-align:center;width:70px">Clase</th>
      <th style="text-align:center;width:50px">Puntos</th>
      <th style="text-align:center;width:70px">Prof.</th>
      <th>Analisis</th>
      <th style="text-align:center;width:60px">Estado</th>
    </tr>
    ${zonesHTML}
  </table>
  <div style="margin-top:8px;font-size:11px;color:#666">
    <strong>Total:</strong> ${totalMuestras} muestras compuestas | ${totalPuntos} puntos GPS | ${fields.length} campo(s)
  </div>
</div>

<div style="margin-top:16px;padding:10px;background:#FFF3E0;border:1px solid #FFB74D;border-radius:6px;font-size:11px">
  <strong>Obs:</strong> Cada muestra compuesta es la mezcla de 1 punto principal + submuestras de la misma zona de manejo.
  Los codigos QR de las bolsas IBRA vinculan los datos de campo con los resultados de laboratorio.
</div>

<!-- PAGE 2: DETALLE -->
<div class="page-break"></div>
<div class="header">
  <div><h1 style="font-size:16px;color:#333">Detalle de Puntos por Zona</h1></div>
  <div style="text-align:right;font-size:11px;color:#888">${project.name} — ${today}</div>
</div>

${detailHTML}

<div class="footer">
  Generado por PIX Muestreo v3.20.0 — Pixadvisor Agricultura de Precision — pixadvisor.network — ${new Date().toLocaleString('es')}
</div>

</body></html>`;

    const reportFileName = `reporte_ibra_${project.name.replace(/\s/g, '_')}_${today}.html`;

    // Backup report in IndexedDB (persists inside the APK)
    try {
      await pixDB.saveFile({
        fieldId: fields[0]?.id || null, projectName: project.name, fieldName: fields.map(f => f.name).join(', '),
        fileName: reportFileName, type: 'ibra_report', mimeType: 'text/html', content: html
      });
    } catch (e) { console.warn('[Report] IndexedDB save error:', e.message); }

    // Open in new window for print
    const win = window.open('', '_blank', 'width=800,height=1000');
    if (win) {
      win.document.write(html);
      win.document.close();
      this.toast('Reporte generado + respaldado', 'success');
    } else {
      // Fallback: download as HTML
      this._downloadBlob(html, reportFileName, 'text/html');
      this.toast('Reporte descargado + respaldado', 'success');
    }
  }

  addSyncLog(message) {
    const log = document.getElementById('syncLog');
    if (!log) return;
    // B8 FIX: Use 24h format for consistent time display across locales
    const now = new Date();
    const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    log.innerHTML += `<div class="sync-log-entry"><span class="time">${time}</span>${escH(message)}</div>`;
    log.scrollTop = log.scrollHeight;
  }

  // ═══════════════════════════════════════════════
  // MIS ARCHIVOS — Offline file backup management
  // ═══════════════════════════════════════════════

  async loadSavedFiles() {
    const container = document.getElementById('savedFilesList');
    if (!container) return;

    try {
      const files = await pixDB.getFiles();
      if (!files || files.length === 0) {
        container.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:16px;font-size:13px">No hay archivos guardados</div>';
        return;
      }

      const typeIcons = { ibra_report: '📄', track: '🗺', boundary: '📐', backup: '💾' };
      const typeLabels = { ibra_report: 'Reporte IBRA', track: 'Trayecto GPS', boundary: 'Perimetro', backup: 'Backup' };

      container.innerHTML = files.map(f => {
        const icon = typeIcons[f.type] || '📁';
        const label = typeLabels[f.type] || f.type;
        const size = f.sizeBytes ? (f.sizeBytes > 1024 ? Math.round(f.sizeBytes / 1024) + ' KB' : f.sizeBytes + ' B') : '—';
        const date = f.createdAt ? new Date(f.createdAt).toLocaleString('es', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
        const syncBadge = f.synced ? '<span style="color:#22c55e;font-size:10px">● Sync</span>' : '<span style="color:#f59e0b;font-size:10px">● Pendiente</span>';

        return `<div class="saved-file-item" style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid rgba(255,255,255,0.05)">
          <span style="font-size:20px">${icon}</span>
          <div style="flex:1;min-width:0">
            <div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escH(f.fileName)}</div>
            <div style="font-size:11px;color:var(--text-muted)">${label} · ${escH(f.fieldName || '')} · ${size} · ${date} ${syncBadge}</div>
          </div>
          <button class="action-btn secondary" style="padding:6px 10px;font-size:11px;border-radius:8px;white-space:nowrap" onclick="app.redownloadFile(${f.id})">Descargar</button>
          <button style="background:none;border:none;color:var(--text-muted);font-size:16px;cursor:pointer;padding:4px" onclick="app.deleteSavedFile(${f.id})">✕</button>
        </div>`;
      }).join('');
    } catch (e) {
      container.innerHTML = `<div style="color:var(--text-muted);padding:12px;font-size:12px">Error: ${escH(e.message)}</div>`;
    }

    // Update file count badge
    const badge = document.getElementById('savedFilesCount');
    if (badge) {
      const files = await pixDB.getFiles();
      badge.textContent = files.length;
    }
  }

  async redownloadFile(fileId) {
    try {
      const file = await pixDB.get('files', fileId);
      if (!file || !file.content) {
        this.toast('Archivo sin contenido', 'error');
        return;
      }
      // Use getFileAsBlob so legacy base64-data-URL rows AND new Blob-stored
      // rows both decode correctly. Previously passing a base64 data URL
      // string to _downloadBlob would write the literal data-URL text into
      // the downloaded PDF, corrupting it.
      const blob = await pixDB.getFileAsBlob(fileId);
      if (!blob) {
        this.toast('No se pudo leer el archivo', 'error');
        return;
      }
      const url = URL.createObjectURL(blob);
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = file.fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } finally {
        URL.revokeObjectURL(url);
      }
      this.toast(`Descargado: ${file.fileName}`, 'success');
    } catch (e) {
      this.toast('Error: ' + e.message, 'error');
    }
  }

  async deleteSavedFile(fileId) {
    const ok = await pixModal.confirm('Eliminar archivo', 'Se eliminará el respaldo interno. El archivo descargado en Downloads no se afecta.', { confirmText: 'Eliminar' });
    if (!ok) return;
    try {
      await pixDB.delete('files', fileId);
      this.toast('Archivo eliminado', 'success');
      this.loadSavedFiles();
    } catch (e) {
      this.toast('Error: ' + e.message, 'error');
    }
  }

  // ═══════════════════════════════════════════════
  // AUTO-SAVE REPORTS OFFLINE — on field completion
  // ═══════════════════════════════════════════════

  async _autoSaveFieldReports(field) {
    if (!field) return;
    const project = this.currentProject || await pixDB.get('projects', field.projectId);
    if (!project) return;

    const fieldName = (field.name || 'campo').replace(/[^a-zA-Z0-9_-]/g, '_');
    const today = new Date().toISOString().slice(0, 10);
    let filesSaved = 0;

    // 1. Auto-generate IBRA report HTML → Download + IndexedDB backup
    try {
      const ibra = await this.loadIbraSettings();
      const fields = [field];
      const allSamples = await pixDB.getAll('samples');
      const collector = await pixDB.getSetting('collectorName') || '';
      const html = await this._buildIbraReportHTML(project, fields, allSamples, ibra, collector, today);
      const fileName = `IBRA_${fieldName}_${today}.html`;

      // Download to phone
      this._downloadBlob(html, fileName, 'text/html');

      // Backup in IndexedDB
      await pixDB.saveFile({
        fieldId: field.id, projectName: project.name, fieldName: field.name,
        fileName, type: 'ibra_report', mimeType: 'text/html', content: html
      });
      filesSaved++;
      this.addSyncLog(`📄 IBRA guardado: ${fileName}`);
    } catch (e) {
      console.warn('[AutoSave] IBRA report error:', e.message);
      this.toast('Error generando reporte IBRA: ' + e.message, 'warning');
    }

    // 2. Auto-save track report → Download + IndexedDB backup
    try {
      const tracks = await pixDB.getAllByIndex('tracks', 'fieldId', field.id);
      if (tracks.length > 0) {
        const trackGeoJSON = this._buildTrackGeoJSON(tracks, field, project);
        const content = JSON.stringify(trackGeoJSON, null, 2);
        const fileName = `trayecto_${fieldName}_${today}.geojson`;

        this._downloadBlob(content, fileName, 'application/json');

        await pixDB.saveFile({
          fieldId: field.id, projectName: project.name, fieldName: field.name,
          fileName, type: 'track', mimeType: 'application/geo+json', content
        });
        filesSaved++;
        this.addSyncLog(`🗺 Trayecto guardado: ${fileName}`);
      }
    } catch (e) {
      console.warn('[AutoSave] Track report error:', e.message);
      this.toast('Error guardando trayecto: ' + e.message, 'warning');
    }

    // 3. Auto-save field boundary as GeoJSON → Download + IndexedDB backup
    if (field.boundary) {
      try {
        const content = JSON.stringify(field.boundary, null, 2);
        const fileName = `perimetro_${fieldName}_${today}.geojson`;

        this._downloadBlob(content, fileName, 'application/json');

        await pixDB.saveFile({
          fieldId: field.id, projectName: project.name, fieldName: field.name,
          fileName, type: 'boundary', mimeType: 'application/geo+json', content
        });
        filesSaved++;
        this.addSyncLog(`📐 Perimetro guardado: ${fileName}`);
      } catch (e) {
        console.warn('[AutoSave] Boundary save error:', e.message);
        this.toast('Error guardando perimetro: ' + e.message, 'warning');
      }
    }

    this.toast(`${filesSaved} archivos guardados (Downloads + respaldo interno)`, 'success');
  }

  // Helper: download a string as file via Blob
  _downloadBlob(content, fileName, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // Build track GeoJSON with daily trajectory
  _buildTrackGeoJSON(tracks, field, project) {
    const features = tracks.map((t, idx) => ({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: (t.positions || []).map(p => [p.lng, p.lat])
      },
      properties: {
        field: field.name,
        project: project.name,
        trackIndex: idx + 1,
        startTime: t.startTime,
        endTime: t.endTime,
        pointCount: (t.positions || []).length,
        distanceKm: this._calcTrackDistance(t.positions || [])
      }
    }));
    return { type: 'FeatureCollection', features };
  }

  _calcTrackDistance(positions) {
    let dist = 0;
    for (let i = 1; i < positions.length; i++) {
      dist += gpsNav.distanceTo(positions[i - 1].lat, positions[i - 1].lng, positions[i].lat, positions[i].lng);
    }
    return Math.round(dist) / 1000; // meters → km, rounded
  }

  // Build complete IBRA report HTML (async — loads points from DB for clase + planned data)
  async _buildIbraReportHTML(project, fields, allSamples, ibra, collector, today) {
    let zonesHTML = '';
    let detailHTML = '';
    let totalMuestras = 0;
    let totalPuntos = 0;

    for (const field of fields) {
      const points = await pixDB.getAllByIndex('points', 'fieldId', field.id);
      const fieldSamples = allSamples.filter(s => s.fieldId === field.id);

      // Group by zone (same logic as manual generateFieldReport)
      const zones = {};
      for (const p of points) {
        const z = this._detectZone(p);
        if (!zones[z]) zones[z] = { principal: null, subs: [], samples: [] };
        if (this._detectPointType(p) === 'principal') zones[z].principal = p;
        else zones[z].subs.push(p);
      }
      for (const s of fieldSamples) {
        const z = s.zona || 1;
        if (zones[z]) zones[z].samples.push(s);
      }

      const sortedZones = Object.keys(zones).sort((a, b) => {
        const na = parseFloat(a), nb = parseFloat(b);
        return (!isNaN(na) && !isNaN(nb)) ? na - nb : String(a).localeCompare(String(b));
      });

      // Field header row
      zonesHTML += `<tr style="background:#e8f5e9"><td colspan="7" style="font-weight:700;padding:8px">
        ${escH(field.name)} — ${field.area ? field.area.toFixed(1) + ' ha' : ''}</td></tr>`;

      for (const zk of sortedZones) {
        const z = zones[zk];
        const clase = z.principal?.properties?.clase || field.zonasMetadata?.[zk - 1]?.clase || '';
        const qr = z.samples.find(s => s.zoneBarcode)?.zoneIbraSampleId || z.samples.find(s => s.zoneBarcode)?.zoneBarcode || '—';
        const depth = z.samples[0]?.depth || '0-20';
        const tipo = z.samples[0]?.sampleType || '—';
        const nPts = 1 + z.subs.length;
        const sampled = z.samples.length > 0;
        totalMuestras++;
        totalPuntos += nPts;

        const claseColor = clase === 'Alta' ? '#4CAF50' : clase === 'Media' ? '#FFC107' : clase === 'Baja' ? '#F44336' : '#607D8B';

        zonesHTML += `<tr>
          <td style="text-align:center;font-weight:600">${zk}</td>
          <td style="font-family:monospace;font-size:11px">${qr}</td>
          <td style="text-align:center"><span style="padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;color:#fff;background:${claseColor}">${clase || '—'}</span></td>
          <td style="text-align:center">${nPts}</td>
          <td style="text-align:center">${depth} cm</td>
          <td>${tipo}</td>
          <td style="text-align:center;color:${sampled ? '#4CAF50' : '#F44336'};font-weight:600">${sampled ? 'OK' : 'Pendiente'}</td>
        </tr>`;

        // Detail table per zone (principal first, then subs)
        const allZonePoints = [z.principal, ...z.subs.sort((a, b) => this._getSubOrder(a) - this._getSubOrder(b))].filter(Boolean);
        detailHTML += `<div style="margin-bottom:20px">
          <h3 style="margin:0 0 6px;font-size:14px;color:#333;border-bottom:2px solid ${claseColor};padding-bottom:4px">
            ${escH(field.name)} — Zona ${zk} (${escH(clase)}) — QR: ${escH(qr)}
          </h3>
          <table style="width:100%;border-collapse:collapse;font-size:11px">
            <tr style="background:#f5f5f5">
              <th style="padding:4px 6px;text-align:left;border:1px solid #ddd">Punto</th>
              <th style="padding:4px 6px;text-align:left;border:1px solid #ddd">Tipo</th>
              <th style="padding:4px 6px;text-align:right;border:1px solid #ddd">Latitud</th>
              <th style="padding:4px 6px;text-align:right;border:1px solid #ddd">Longitud</th>
              <th style="padding:4px 6px;text-align:center;border:1px solid #ddd">Prof.</th>
              <th style="padding:4px 6px;text-align:center;border:1px solid #ddd">Precision</th>
              <th style="padding:4px 6px;text-align:center;border:1px solid #ddd">Hora</th>
            </tr>`;

        for (const p of allZonePoints) {
          const s = fieldSamples.find(s => s.pointId === p.id);
          const isPrin = this._detectPointType(p) === 'principal';
          const hora = s?.collectedAt ? new Date(s.collectedAt).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }) : '—';
          const acc = PixPrecision.texto(s);
          const lat = s?.lat || p.lat;
          const lng = s?.lng || p.lng;

          detailHTML += `<tr style="${isPrin ? 'background:#fff3e0;font-weight:600' : ''}">
              <td style="padding:3px 6px;border:1px solid #ddd">${p.name || p.id}</td>
              <td style="padding:3px 6px;border:1px solid #ddd">${isPrin ? 'Principal' : 'Sub'}</td>
              <td style="padding:3px 6px;border:1px solid #ddd;text-align:right;font-family:monospace">${lat.toFixed(6)}</td>
              <td style="padding:3px 6px;border:1px solid #ddd;text-align:right;font-family:monospace">${lng.toFixed(6)}</td>
              <td style="padding:3px 6px;border:1px solid #ddd;text-align:center">${s?.depth || '0-20'}</td>
              <td style="padding:3px 6px;border:1px solid #ddd;text-align:center">${acc}</td>
              <td style="padding:3px 6px;border:1px solid #ddd;text-align:center">${hora}</td>
            </tr>`;
        }
        detailHTML += '</table></div>';
      }
    }

    // Full professional 2-page A4 HTML (same quality as manual report)
    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>Reporte IBRA — ${project.name}</title>
<style>
  @page { size: A4; margin: 15mm; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 13px; color: #333; margin: 0; padding: 20px; }
  .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #4CAF50; padding-bottom: 12px; margin-bottom: 16px; }
  .header h1 { font-size: 18px; margin: 0; color: #2E7D32; }
  .header .logo { font-size: 22px; font-weight: 800; color: #F44336; }
  .section { margin-bottom: 16px; }
  .section-title { font-size: 13px; font-weight: 700; color: #fff; padding: 6px 12px; margin-bottom: 0; }
  .section-title.ibra { background: #F44336; }
  .section-title.green { background: #4CAF50; }
  .info-grid { display: grid; grid-template-columns: 140px 1fr; gap: 0; border: 1px solid #ddd; }
  .info-grid .label { background: #f5f5f5; padding: 5px 10px; font-weight: 600; font-size: 11px; border-bottom: 1px solid #ddd; border-right: 1px solid #ddd; }
  .info-grid .value { padding: 5px 10px; font-size: 12px; border-bottom: 1px solid #ddd; }
  table { width: 100%; border-collapse: collapse; }
  th { background: #e8f5e9; padding: 6px 8px; text-align: left; font-size: 11px; border: 1px solid #ddd; }
  td { padding: 5px 8px; border: 1px solid #ddd; font-size: 12px; }
  .page-break { page-break-before: always; }
  .footer { margin-top: 24px; text-align: center; font-size: 10px; color: #999; border-top: 1px solid #eee; padding-top: 8px; }
  .obs { margin-top:16px;padding:10px;background:#FFF3E0;border:1px solid #FFB74D;border-radius:6px;font-size:11px; }
  @media print { .no-print { display: none; } body { padding: 0; } }
</style>
</head>
<body>

<div class="no-print" style="text-align:center;margin-bottom:16px">
  <button onclick="window.print()" style="padding:12px 32px;background:#4CAF50;color:#fff;border:none;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer">
    Imprimir / Guardar como PDF
  </button>
</div>

<!-- PAGE 1: FICHA DE ENVIO -->
<div class="header">
  <div>
    <div class="logo">IBRA <span style="font-size:11px;color:#666;font-weight:400">megalab</span></div>
    <div style="font-size:10px;color:#888">FICHA PARA ENVIO DE AMOSTRAS</div>
  </div>
  <div style="text-align:right">
    <h1>PIX Muestreo</h1>
    <div style="font-size:10px;color:#888">Pixadvisor Agricultura de Precision</div>
  </div>
</div>

<div class="section">
  <div class="section-title ibra">1. SOLICITANTE (Cadastro IBRA)</div>
  <div class="info-grid">
    <div class="label">Solicitante</div><div class="value">${escH(ibra.solicitante)}</div>
    <div class="label">Responsavel</div><div class="value">${escH(ibra.responsavel)}</div>
    <div class="label">Telefone</div><div class="value">${escH(ibra.telefone)}</div>
    <div class="label">CPF/CNPJ</div><div class="value">${escH(ibra.cnpj)}</div>
    <div class="label">Endereco</div><div class="value">${escH(ibra.endereco)}</div>
    <div class="label">Municipio/UF</div><div class="value">${escH(ibra.municipio)} - ${escH(ibra.uf)} | CEP: ${escH(ibra.cep)}</div>
    <div class="label">E-mail laudos</div><div class="value">${escH(ibra.email)}</div>
  </div>
</div>

<div class="section">
  <div class="section-title green">2. CLIENTE / PROPRIEDADE</div>
  <div class="info-grid">
    <div class="label">Cliente</div><div class="value" style="font-weight:700;font-size:14px">${escH(project.client || '—')}</div>
    <div class="label">Hacienda</div><div class="value" style="font-weight:700;font-size:14px">${escH(project.name)}</div>
    <div class="label">Campo/Lote</div><div class="value">${fields.map(f => escH(f.name) + (f.area ? ' (' + f.area.toFixed(1) + ' ha)' : '')).join(', ')}</div>
    <div class="label">Fecha colecta</div><div class="value">${today}</div>
    <div class="label">Tecnico</div><div class="value">${escH(collector)}</div>
    <div class="label">Total puntos GPS</div><div class="value">${totalPuntos} puntos georreferenciados</div>
  </div>
</div>

<div class="section">
  <div class="section-title green">3. AMOSTRAS POR ZONA DE MANEJO</div>
  <table>
    <tr>
      <th style="text-align:center;width:40px">Zona</th>
      <th>QR IBRA</th>
      <th style="text-align:center;width:70px">Clase</th>
      <th style="text-align:center;width:50px">Puntos</th>
      <th style="text-align:center;width:70px">Prof.</th>
      <th>Analisis</th>
      <th style="text-align:center;width:60px">Estado</th>
    </tr>
    ${zonesHTML}
  </table>
  <div style="margin-top:8px;font-size:11px;color:#666">
    <strong>Total:</strong> ${totalMuestras} muestras compuestas | ${totalPuntos} puntos GPS | ${fields.length} campo(s)
  </div>
</div>

<div class="obs">
  <strong>Obs:</strong> Cada muestra compuesta es la mezcla de 1 punto principal + submuestras de la misma zona de manejo.
  Los codigos QR de las bolsas IBRA vinculan los datos de campo con los resultados de laboratorio.
</div>

<!-- PAGE 2: DETALLE -->
<div class="page-break"></div>
<div class="header">
  <div><h1 style="font-size:16px;color:#333">Detalle de Puntos por Zona</h1></div>
  <div style="text-align:right;font-size:11px;color:#888">${escH(project.name)} — ${today}</div>
</div>

${detailHTML}

<div class="footer">
  Generado por PIX Muestreo v3.20.0 — Pixadvisor Agricultura de Precision — pixadvisor.network — ${new Date().toLocaleString('es')}
</div>

</body></html>`;
  }

  // ═══════════════════════════════════════════════
  // AUTO-SYNC 24H — triggers sync if not synced in 24 hours
  // ═══════════════════════════════════════════════

  async _checkAutoSync() {
    const lastSync = await pixDB.getSetting('lastSyncTime');
    const now = Date.now();

    // v3.17.4 FIX (P1-1): always check for unsynced samples on app load and
    // flush them if online. Without this, samples collected on a previous
    // offline session sit at synced=0 forever (until 24h elapses or the
    // técnico goes offline → online again, which won't happen if they're
    // already online when opening the app).
    let pendingSamples = 0;
    try {
      const allSamples = await pixDB.getAll('samples');
      pendingSamples = allSamples.filter(s => !s.synced || s.synced === 0).length;
    } catch (_) { /* ignore */ }

    if (pendingSamples > 0 && navigator.onLine) {
      console.log(`[AutoSync] ${pendingSamples} pending sample(s) on app load — triggering sync`);
      this.addSyncLog(`⏰ ${pendingSamples} muestra(s) pendiente(s) — sincronizando...`);
      setTimeout(() => this._runAutoSync(), 1500);
    } else if (!lastSync) {
      // First login ever — sync immediately to pull orders
      console.log('[AutoSync] First login — auto-triggering sync');
      this.addSyncLog('⏰ Primer inicio: sincronizando...');
      setTimeout(() => this._runAutoSync(), 1500);
    } else {
      const elapsed = now - parseInt(lastSync);
      const TWENTY_FOUR_H = 24 * 60 * 60 * 1000;
      if (elapsed > TWENTY_FOUR_H) {
        console.log('[AutoSync] 24h since last sync — auto-triggering');
        this.addSyncLog('⏰ Auto-sync: 24h sin sincronizar');
        this._runAutoSync();
      }
    }
    // Also listen for connectivity changes (debounced to prevent sync storms on flaky connections)
    window.addEventListener('online', () => {
      if (this._onlineDebounce) clearTimeout(this._onlineDebounce);
      this._onlineDebounce = setTimeout(() => this._runAutoSync(), 5000);
    });
  }

  async _runAutoSync() {
    if (this._autoSyncing) return;
    this._autoSyncing = true;
    try {
      // Sync to Cloud first (lighter)
      if (pixCloud.isEnabled()) {
        try {
          const result = await pixCloud.syncAll();
          this.addSyncLog(`☁ Auto-sync: ${result.synced} campos`);
          // v3.17.4: surface conflicts and auth failures in the auto-sync path too.
          if (result.conflicts > 0) {
            this.toast(`⚠ ${result.conflicts} muestra(s) sobreescrita(s) por otro técnico`, 'warning', 6000);
            this.addSyncLog(`⚠ Auto-sync: ${result.conflicts} conflicto(s) resuelto(s)`);
          }
          if (result.authFailed) {
            this.toast('⛔ Sesión nube vencida — reconfigura en Ajustes para sincronizar', 'error', 8000);
            this.addSyncLog('⛔ Auto-sync: sesión nube vencida');
          }
          // v3.17.5 / P1-1: stuck-field warning (retry counter ceiling).
          if (result.permanentlyFailed > 0) {
            const names = (result.stuckFields || []).join(', ');
            this.toast(
              `⚠ ${result.permanentlyFailed} campo(s) bloqueados: ${names} — usa "Reintentar fallidos" en Sincronización`,
              'warning',
              8000
            );
            this.addSyncLog(`⚠ Auto-sync: ${result.permanentlyFailed} campo(s) bloqueados (reintento manual requerido)`);
          }
          // v3.18.1: if some fields synced and some errored, surface the
          // partial failure (was previously hidden in lastError).
          if (result.lastError && result.synced < result.total) {
            this.addSyncLog(`⚠ Auto-sync error parcial: ${result.lastError}`);
          }
        } catch (e) {
          // v3.18.1: was console.warn-only — técnico had no idea sync
          // failed. Now show a toast + sync log entry so they at least
          // know to retry manually.
          console.warn('[AutoSync] Cloud:', e.message);
          this.toast('⚠ Auto-sync nube falló: ' + (e.message || 'error'), 'warning', 5000);
          this.addSyncLog(`☁ Auto-sync error: ${e.message || 'desconocido'}`);
        }
        // Upload pending boundaries + auxiliary syncs (each independently guarded)
        try { await this._syncBoundariesToCloud(); } catch (e) { /* silent */ }
        try { await this._registerDevice(); } catch (e) { /* silent */ }
        try { await this._syncCloudCredentials(); } catch (e) { /* silent */ }
        try { await this._pullCloudOrders(); } catch (e) { /* silent */ }
      }
      // Sync to Drive if authenticated
      if (driveSync.isAuthenticated()) {
        try {
          const result = await driveSync.syncAll();
          this.addSyncLog(`📁 Auto-sync: ${result.synced} muestras a Drive`);
        } catch (e) { console.warn('[AutoSync] Drive:', e.message); }
      }
      await pixDB.setSetting('lastSyncTime', String(Date.now()));
      this.toast('Auto-sync completado', 'success');
    } catch (e) {
      console.warn('[AutoSync] Error:', e.message);
    } finally {
      this._autoSyncing = false;
    }
  }

  // ═══════════════════════════════════════════════
  // SYNC BOUNDARIES TO CLOUD — upload perimeters as GeoJSON
  // ═══════════════════════════════════════════════

  async _syncBoundariesToCloud() {
    if (!pixCloud.isEnabled()) return;
    const settings = pixCloud.getSettings ? pixCloud.getSettings() : null;
    if (!settings) return;
    try {
      const allFields = await pixDB.getAll('fields');
      const techName = await pixDB.getSetting('collectorName') || 'Tecnico';
      for (const field of allFields) {
        if (!field.boundary) continue;
        const project = await pixDB.get('projects', field.projectId);
        if (!project) continue;
        // UPSERT boundary into field_syncs (creates record if it doesn't exist)
        try {
          await pixCloud._fetch('/field_syncs?on_conflict=project,field_name', {
            method: 'POST',
            _prefer: 'resolution=merge-duplicates,return=minimal',
            body: JSON.stringify({
              project: project.name,
              field_name: field.name,
              boundary: field.boundary,
              area_ha: field.area || null,
              technician: techName,
              synced_at: new Date().toISOString()
            })
          });
        } catch (e) { console.warn('[Cloud] Boundary upsert failed for', field.name, e.message); }
      }
    } catch (e) {
      console.warn('[Cloud] Boundary sync error:', e.message);
    }
  }

  // ===== SETTINGS =====
  async connectDrive() {
    try {
      // FIX: There are TWO inputs with id="driveClientId" (index.html + admin.js)
      // getElementById returns the first; querySelectorAll gets all of them
      const inputs = document.querySelectorAll('#driveClientId');
      let clientId = '';
      inputs.forEach(inp => {
        inp.blur();
        const v = inp.value.trim();
        if (v && v.length > clientId.length) clientId = v;
      });

      if (!clientId) {
        this.toast('Pega el Client ID y toca Conectar', 'warning');
        return;
      }
      // Aggressive sanitization: strip ALL non-visible/non-ASCII characters
      clientId = clientId.replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, '').trim();
      console.log('[Drive] Sanitized clientId:', JSON.stringify(clientId), 'len:', clientId.length);

      if (!clientId.includes('.apps.googleusercontent.com')) {
        this.toast('Client ID inválido (debe terminar en .apps.googleusercontent.com)', 'error');
        return;
      }

      // Sync all inputs with the resolved value
      inputs.forEach(inp => inp.value = clientId);

      this._updateDriveStatus('connecting');
      this.toast('Conectando con Google Drive...', 'success');
      await pixDB.setSetting('driveClientId', clientId);

      await driveSync.init(clientId);
      await driveSync.authenticate();
    } catch (e) {
      console.error('[Drive] connectDrive error:', e);
      this._updateDriveStatus('error');
      this.toast('Error Drive: ' + e.message, 'error');
    }
  }

  _updateDriveStatus(state) {
    const statusEl = document.getElementById('driveStatus');
    if (!statusEl) return;
    const states = {
      disconnected: { text: 'Desconectado', color: '#ef4444', icon: '○' },
      connecting:   { text: 'Conectando...', color: '#f59e0b', icon: '◌' },
      connected:    { text: 'Conectado', color: '#22c55e', icon: '●' },
      error:        { text: 'Error', color: '#ef4444', icon: '✕' }
    };
    const s = states[state] || states.disconnected;
    statusEl.innerHTML = `<span style="color:${s.color}">${s.icon} ${s.text}</span>`;
  }

  async saveCollectorName() {
    // FIX: admin.js creates duplicate #collectorName — read ALL inputs, use the one with value
    const inputs = document.querySelectorAll('#collectorName');
    let name = '';
    inputs.forEach(inp => {
      const v = inp.value.trim();
      if (v && v.length > name.length) name = v;
    });
    if (name) {
      await pixDB.setSetting('collectorName', name);
      // Sync all inputs
      inputs.forEach(inp => inp.value = name);
      this.toast('Nombre guardado: ' + name, 'success');
    } else {
      this.toast('Escribi tu nombre primero', 'warning');
    }
  }

  // Upload field boundary + metadata to Drive (called after boundary trace or import)
  async _syncFieldToDrive(field) {
    if (!driveSync.isAuthenticated()) return;
    if (!field || !field.boundary) return;

    // Resolve project for client/hacienda info
    let clientName = '', projectName = '';
    if (field.projectId) {
      const project = await pixDB.get('projects', field.projectId);
      if (project) {
        clientName = (project.client || '').trim();
        projectName = (project.name || '').trim();
      }
    }

    const rootFolderId = await driveSync.ensureFolder();
    const folderLabel = clientName || projectName || 'General';
    const clientFolderId = await driveSync.ensureSubfolder(rootFolderId, folderLabel);

    // Build field GeoJSON with full metadata
    const fieldExport = {
      type: 'FeatureCollection',
      name: field.name,
      properties: {
        app: 'PIX Muestreo',
        fieldId: field.id,
        fieldName: field.name,
        client: clientName,
        project: projectName,
        area: field.area,
        updatedAt: field.updatedAt || new Date().toISOString()
      },
      features: field.boundary.features || []
    };

    const fileName = `lote_${field.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.geojson`;
    await driveSync.uploadJSONToFolder(fileName, fieldExport, clientFolderId);
    console.log('[Drive] Field boundary synced:', fileName);
    this.toast(`Lote "${field.name}" sincronizado a Drive`, 'success');
  }

  // 1.3: Auto-backup unsynced work to localStorage (survives DB corruption)
  async _autoBackupToLocalStorage() {
    try {
      const samples = await pixDB.getUnsyncedSamples();
      if (samples.length === 0) return;
      const projects = await pixDB.getAll('projects');
      const backup = {
        ts: new Date().toISOString(),
        version: '3.5.0',
        unsyncedCount: samples.length,
        projects: projects.map(p => ({ id: p.id, name: p.name, client: p.client })),
        samples: samples.map(s => ({
          id: s.id, pointName: s.pointName, fieldId: s.fieldId, zona: s.zona,
          lat: s.lat, lng: s.lng, accuracy: s.accuracy, gpsMethod: s.gpsMethod, gpsDetail: s.gpsDetail || null, depth: s.depth,
          sampleType: s.sampleType, barcode: s.barcode, collector: s.collector,
          collectedAt: s.collectedAt
        }))
      };
      // Rotate: keep last 3 backups
      const prev2 = localStorage.getItem('pix_autobackup_1');
      const prev1 = localStorage.getItem('pix_autobackup_0');
      if (prev1) localStorage.setItem('pix_autobackup_2', prev2 || '');
      if (prev1) localStorage.setItem('pix_autobackup_1', prev1);
      localStorage.setItem('pix_autobackup_0', JSON.stringify(backup));
      console.log(`[AutoBackup] ${samples.length} muestras respaldadas en localStorage`);
    } catch (e) {
      console.warn('[AutoBackup] Failed:', e.message);
    }
  }

  // Track toggle
  async toggleTracking() {
    const btn = document.getElementById('trackBtn');
    if (gpsNav.isTracking) {
      const positions = gpsNav.stopTracking();
      if (this.currentField && positions.length > 0) {
        try {
          await pixDB.add('tracks', {
            fieldId: this.currentField.id,
            positions: positions,
            startTime: positions[0]?.timestamp,
            endTime: positions[positions.length - 1]?.timestamp
          });
          // v3.18.0: clear the incremental snapshot — final track is now in
          // the `tracks` store, the live snapshot is no longer needed.
          await pixDB.setSetting('track_live', null).catch(() => {});
          this.toast('Recorrido guardado', 'success');
        } catch (e) {
          console.error('[Track] Save failed:', e);
          this.toast('Error guardando recorrido', 'error');
        }
      } else {
        this.toast('Recorrido vacio', 'warning');
      }
      btn.classList.remove('active');
    } else {
      gpsNav.startTracking();
      // v3.18.0: drop any prior live snapshot — fresh track starts fresh.
      pixDB.setSetting('track_live', null).catch(() => {});
      btn.classList.add('active');
      this.toast('Grabando recorrido GPS', '');
    }
  }

  // v3.18.0: persist a live-track snapshot to settings every TRACK_FLUSH_EVERY
  // points (gps.js callback). If the app dies mid-jornada, the boot path can
  // recover this snapshot and offer to merge it back. We use settings (small,
  // single-row) instead of `tracks` store because the snapshot is volatile —
  // overwritten each flush — and we don't want autoIncrement noise.
  async _persistTrackSnapshot(positions, mode) {
    if (!this.currentField || !Array.isArray(positions) || positions.length === 0) return;
    try {
      await pixDB.setSetting('track_live', {
        fieldId: this.currentField.id,
        fieldName: this.currentField.name,
        positions,
        startTime: positions[0]?.timestamp,
        lastFlushAt: Date.now(),
        mode: mode || 'incremental'
      });
    } catch (e) {
      console.warn('[Track] snapshot persist failed:', e.message);
    }
  }

  // ===== CONTORNAR TALHÃO (DataFarm feature: field perimeter mapping via GPS) =====

  // Start GPS boundary tracing: walk around field perimeter recording positions
  async startBoundaryTrace() {
    if (this._boundaryTracing) {
      this.stopBoundaryTrace();
      return;
    }

    if (!gpsNav.currentPosition) {
      this.toast('Espera señal GPS antes de iniciar', 'warning');
      return;
    }

    // If no field selected, auto-create one for boundary tracing
    if (!this.currentField) {
      const fieldName = await pixModal.input('Nombre del campo a georreferenciar', [
        { name: 'value', label: 'Nombre', placeholder: 'Ej: Lote Norte', required: true }
      ]);
      if (!fieldName || !fieldName.trim()) return;
      try {
        // Create or reuse project
        let projectId;
        if (this.currentProject) {
          projectId = this.currentProject.id;
        } else {
          projectId = await pixDB.add('projects', {
            name: fieldName.trim(),
            client: '',
            source: 'gps-boundary',
            importDate: new Date().toISOString().slice(0, 10)
          });
          this.currentProject = await pixDB.get('projects', projectId);
        }
        // Create field
        const fieldId = await pixDB.add('fields', {
          projectId,
          name: fieldName.trim(),
          area: null,
          boundary: null
        });
        this.currentField = await pixDB.get('fields', fieldId);
        document.getElementById('currentFieldName').textContent = fieldName.trim();
        document.getElementById('navPanel').style.display = 'block';
        this.toast(`Campo "${fieldName.trim()}" creado`, 'success');
      } catch (e) {
        this.toast('Error al crear campo: ' + e.message, 'error');
        return;
      }
    }

    this._boundaryTracing = true;
    this._boundaryPositions = [];
    this._boundaryPolyline = null;
    this._boundaryPolygonPreview = null;

    // Enable map follow
    pixMap.enableFollow();

    // Start GPS tracking
    gpsNav.startTracking();

    // Record positions at regular intervals (every 2 seconds for better resolution)
    this._boundaryNoSignalTicks = 0;
    this._boundaryInterval = setInterval(() => {
      if (!gpsNav.currentPosition) {
        this._boundaryNoSignalTicks++;
        if (this._boundaryNoSignalTicks >= 5) {
          this.toast('Sin senal GPS — espera o acércate a cielo abierto', 'warning');
          this._boundaryNoSignalTicks = 0;
        }
        return;
      }

      const pos = gpsNav.currentPosition;
      // Warn if accuracy is poor but don't silently skip
      if (pos.accuracy > 20) {
        this._boundaryNoSignalTicks++;
        if (this._boundaryNoSignalTicks >= 5) {
          this.toast(`GPS impreciso (${pos.accuracy.toFixed(0)}m) — sin grabar puntos`, 'warning');
          this._boundaryNoSignalTicks = 0;
        }
        return;
      }
      this._boundaryNoSignalTicks = 0;

      const last = this._boundaryPositions[this._boundaryPositions.length - 1];
      if (last) {
        const dist = gpsNav.distanceTo(pos.lat, pos.lng, last.lat, last.lng);
        if (dist < 2) return; // didn't move enough
      }

      this._boundaryPositions.push({ lat: pos.lat, lng: pos.lng, accuracy: pos.accuracy });

      // Draw CLOSED polygon preview on map (not just polyline)
      this._updateBoundaryPreview();

      // Update stop bar counter
      const countEl = document.getElementById('boundaryPtCount');
      if (countEl) countEl.textContent = this._boundaryPositions.length;
    }, 2000);

    // Show prominent stop bar at bottom of map
    this._showBoundaryStopBar();

    // Highlight the boundary button
    const btn = document.getElementById('boundaryBtn');
    if (btn) btn.classList.add('active');

    this.toast('Camina alrededor del lote. El area se dibuja en tiempo real.', 'success');
  }

  // Update the closed polygon preview while tracing
  _updateBoundaryPreview() {
    if (!pixMap.map) return;
    const positions = this._boundaryPositions;
    if (positions.length < 2) return;

    // Remove old layers
    if (this._boundaryPolyline) pixMap.map.removeLayer(this._boundaryPolyline);
    if (this._boundaryPolygonPreview) pixMap.map.removeLayer(this._boundaryPolygonPreview);

    const latlngs = positions.map(p => [p.lat, p.lng]);

    // Draw walked path (solid green line)
    this._boundaryPolyline = L.polyline(latlngs, {
      color: '#7FD633', weight: 3, opacity: 0.9
    }).addTo(pixMap.map);

    // Draw closing line + polygon fill (dashed line from last to first point)
    if (positions.length >= 3) {
      this._boundaryPolygonPreview = L.polygon(latlngs, {
        color: '#7FD633', weight: 2, dashArray: '6,6', opacity: 0.5,
        fillColor: '#7FD633', fillOpacity: 0.08
      }).addTo(pixMap.map);
    }
  }

  // Show a prominent bar at bottom of map during boundary tracing
  _showBoundaryStopBar() {
    // Remove if already exists
    const existing = document.getElementById('boundaryStopBar');
    if (existing) existing.remove();

    const bar = document.createElement('div');
    bar.id = 'boundaryStopBar';
    bar.style.cssText = 'position:fixed;bottom:60px;left:0;right:0;z-index:9999;padding:12px 16px;background:linear-gradient(135deg,rgba(127,214,51,0.95),rgba(13,148,136,0.95));display:flex;align-items:center;justify-content:space-between;gap:12px;backdrop-filter:blur(8px);box-shadow:0 -4px 20px rgba(0,0,0,0.4);';
    bar.innerHTML = `
      <div style="color:white">
        <div style="font-size:14px;font-weight:700">Trazando perimetro GPS</div>
        <div style="font-size:12px;opacity:0.85"><span id="boundaryPtCount">${this._boundaryPositions.length}</span> puntos registrados</div>
      </div>
      <button onclick="app.stopBoundaryTrace()" style="padding:10px 20px;border-radius:10px;border:2px solid white;background:rgba(255,255,255,0.15);color:white;font-size:14px;font-weight:700;cursor:pointer;white-space:nowrap">
        CERRAR Y GUARDAR
      </button>
    `;
    document.body.appendChild(bar);
  }

  // Stop boundary tracing and save as field boundary GeoJSON
  async stopBoundaryTrace() {
    if (!this._boundaryTracing) return;

    clearInterval(this._boundaryInterval);
    this._boundaryTracing = false;
    gpsNav.stopTracking();

    const positions = this._boundaryPositions || [];
    if (positions.length < 4) {
      this.toast('Necesitas al menos 4 puntos para cerrar un area. Camina mas.', 'warning');
      this._cleanupBoundaryTrace();
      return;
    }

    // Close the polygon (first point = last point)
    const coords = positions.map(p => [p.lng, p.lat]);
    coords.push(coords[0]); // close ring

    // Create GeoJSON polygon
    const geojson = {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [coords] },
        properties: {
          name: this.currentField?.name || 'Campo',
          tracedAt: new Date().toISOString(),
          pointCount: positions.length,
          method: 'GPS boundary trace'
        }
      }]
    };

    // C4 FIX: Correct Shoelace formula — convert ALL coords to meters first
    const centerLat = positions.reduce((s, p) => s + p.lat, 0) / positions.length;
    const mPerDegLat = 111320;
    const mPerDegLng = 111320 * Math.cos(centerLat * Math.PI / 180);

    // Convert to local metric coordinates
    const mCoords = positions.map(p => ({
      x: p.lng * mPerDegLng,
      y: p.lat * mPerDegLat
    }));

    // Shoelace formula on metric coords
    let area = 0;
    for (let i = 0; i < mCoords.length; i++) {
      const j = (i + 1) % mCoords.length;
      area += mCoords[i].x * mCoords[j].y;
      area -= mCoords[j].x * mCoords[i].y;
    }
    area = Math.abs(area / 2) / 10000; // m² → hectares

    // Save to field in DB
    if (this.currentField) {
      try {
        this.currentField.boundary = geojson;
        this.currentField.area = Math.round(area * 100) / 100;
        this.currentField.updatedAt = new Date().toISOString();
        await pixDB.put('fields', this.currentField);

        // Reload field on map
        this.loadFieldOnMap(this.currentField);
        this.toast(`Area guardada: ${positions.length} puntos, ${area.toFixed(2)} ha`, 'success');
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);

        // ═══ SAVE BOUNDARY AS INDEPENDENT FILE (GeoJSON) ═══
        const projectName = this.currentProject?.name || 'SinProyecto';
        const fieldName = this.currentField.name || 'SinCampo';
        const today = new Date().toISOString().slice(0, 10);
        const timestamp = new Date().toISOString();
        const techName = await pixDB.getSetting('collectorName') || 'Tecnico';

        // Enrich GeoJSON with metadata for independent use
        const independentGeojson = JSON.parse(JSON.stringify(geojson));
        independentGeojson.features[0].properties = {
          ...independentGeojson.features[0].properties,
          project: projectName,
          field: fieldName,
          area_ha: Math.round(area * 100) / 100,
          technician: techName,
          tracedAt: timestamp,
          pointCount: positions.length,
          method: 'GPS boundary trace',
          app: 'PIX-Muestreo'
        };

        const boundaryContent = JSON.stringify(independentGeojson, null, 2);
        const boundaryFileName = `perimetro_${projectName}_${fieldName}_${today}.geojson`;

        // Save to IndexedDB as independent file
        await pixDB.saveFile({
          fieldId: this.currentField.id,
          projectName: projectName,
          fieldName: fieldName,
          fileName: boundaryFileName,
          type: 'boundary',
          mimeType: 'application/geo+json',
          content: boundaryContent,
          area_ha: Math.round(area * 100) / 100,
          technician: techName,
          synced: 0,
          createdAt: timestamp
        });
        console.log('[Boundary] Independent file saved:', boundaryFileName);

        // Auto-download to phone storage
        this._downloadBlob(boundaryContent, boundaryFileName, 'application/json');

        // Sync boundary to cloud immediately if online
        if (navigator.onLine && pixCloud.isEnabled()) {
          this._syncBoundariesToCloud().catch(e =>
            console.warn('[Boundary] Cloud sync deferred:', e.message));
        }

        // Upload field boundary to Drive if authenticated
        if (driveSync.isAuthenticated()) {
          this._syncFieldToDrive(this.currentField).catch(e => {
            console.warn('[Drive] Field sync error:', e.message);
          });
        }

        this.toast(`Perimetro guardado: ${boundaryFileName}`, 'success');
      } catch (err) {
        console.error('[Boundary] Save error:', err);
        this.toast('Error al guardar el area: ' + err.message, 'error');
      }
    } else {
      this.toast('Error: no hay campo seleccionado. El area no se guardo.', 'error');
    }

    this._cleanupBoundaryTrace();
  }

  _cleanupBoundaryTrace() {
    if (this._boundaryPolyline && pixMap.map) {
      pixMap.map.removeLayer(this._boundaryPolyline);
    }
    if (this._boundaryPolygonPreview && pixMap.map) {
      pixMap.map.removeLayer(this._boundaryPolygonPreview);
    }
    this._boundaryPositions = [];
    this._boundaryPolyline = null;
    this._boundaryPolygonPreview = null;

    // Remove stop bar
    const bar = document.getElementById('boundaryStopBar');
    if (bar) bar.remove();

    // Restore boundary button
    const btn = document.getElementById('boundaryBtn');
    if (btn) {
      btn.classList.remove('active');
      btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="3,6 9,3 15,6 21,3 21,18 15,21 9,18 3,21"/></svg>';
    }
  }

  // ===== ZONE COMPLETION WORKFLOW =====

  // Check if all points in a zone are collected
  async _checkZoneComplete(zona) {
    if (!this.currentField) return false;
    const points = await pixDB.getAllByIndex('points', 'fieldId', this.currentField.id);
    const zonePoints = points.filter(p => String(this._detectZone(p)) === String(zona));
    return zonePoints.length > 0 && zonePoints.every(p => p.status === 'collected');
  }

  // Show zone complete modal with QR IBRA scan
  async _openZoneCompleteModal(zona) {
    const points = await pixDB.getAllByIndex('points', 'fieldId', this.currentField.id);
    const zonePoints = points.filter(p => String(this._detectZone(p)) === String(zona));
    const subs = zonePoints.filter(p => this._detectPointType(p) === 'submuestra');
    const principal = zonePoints.find(p => this._detectPointType(p) === 'principal');

    // Get zone metadata for class name
    const clase = principal?.properties?.clase || this.currentField?.zonasMetadata?.[zona - 1]?.clase || '';
    const colorMap = { 'Alta': '#4CAF50', 'Media': '#FFEB3B', 'Baja': '#F44336' };
    const color = colorMap[clase] || '#00BFA5';

    // Update modal content
    const badge = document.getElementById('zoneCompleteBadge');
    badge.textContent = `Zona ${zona} (${clase || 'Completa'})`;
    badge.style.background = color;
    badge.style.color = clase === 'Media' ? '#333' : '#fff';

    document.getElementById('zoneCompleteTitle').textContent = `Zona ${zona} completa!`;
    document.getElementById('zoneCompleteSubtitle').textContent =
      `${subs.length} submuestras + 1 principal recolectadas`;

    // Reset QR display
    document.getElementById('zoneBarcodeValue').textContent = 'Sin escanear';
    const detailsEl = document.getElementById('zoneIbraDetails');
    if (detailsEl) detailsEl.style.display = 'none';
    this._zoneCompleteData = { zona, zonePoints };

    // Check if all zones are done
    const allPoints = await pixDB.getAllByIndex('points', 'fieldId', this.currentField.id);
    const allDone = allPoints.every(p => p.status === 'collected');
    const nextBtn = document.querySelector('#zoneCompleteModal .sync-btn');
    if (allDone && nextBtn) {
      nextBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px;height:18px"><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><path d="M22 4L12 14.01l-3-3"/></svg> Campo Completo!';
      // Auto-update cloud order: check if ALL fields in the project are done → completada
      this._autoCheckOrderComplete(this.currentField).catch(() => {});
    }

    gpsNav.clearTarget();
    pixMap.clearNavigationLine();
    this.isNavigating = false;
    if (this._arrivalBeepInterval) { clearInterval(this._arrivalBeepInterval); this._arrivalBeepInterval = null; }
    this._releaseWakeLock && this._releaseWakeLock().catch(() => {});
    const _ov = document.getElementById('mapDistOverlay'); if (_ov) _ov.style.display = 'none';

    document.getElementById('zoneCompleteModal').classList.add('active');
    if (navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 200]);
  }

  // Scan QR IBRA for zone bag
  async scanZoneBarcode() {
    document.getElementById('scannerOverlay').classList.add('active');
    try {
      await barcodeScanner.init('scannerViewfinder', async (code) => {
        // Stop scanner FIRST to release camera before DB operations
        try { await barcodeScanner.stop(); } catch (e) { /* ignore stop errors */ }

        const parsed = BarcodeScanner.parseIBRA(code);
        const display = document.getElementById('zoneBarcodeValue');
        const details = document.getElementById('zoneIbraDetails');

        if (parsed.isIBRA && parsed.sampleId) {
          if (display) display.innerHTML = `<span class="ibra-badge">IBRA</span> ${escH(parsed.sampleId)}`;
          if (details) {
            details.textContent = BarcodeScanner.formatIBRADisplay(parsed);
            details.style.display = 'block';
          }
        } else {
          if (display) display.textContent = code;
          if (details) details.style.display = 'none';
        }

        // Associate QR with all samples in this zone
        if (this._zoneCompleteData) {
          const { zona, zonePoints } = this._zoneCompleteData;
          const samples = await pixDB.getAll('samples');
          const zoneSamples = samples.filter(s =>
            s.fieldId === this.currentField.id && this._zonePointIds(zonePoints).includes(s.pointId)
          );
          for (const s of zoneSamples) {
            s.zoneBarcode = code;
            s.zoneIbraSampleId = parsed.sampleId || null;
            s.zoneIbraRaw = parsed.raw || code;
            await pixDB.put('samples', s);
          }
          this.toast(`QR IBRA asociado a ${zoneSamples.length} muestras de Zona ${zona}`, 'success');
        }

        document.getElementById('scannerOverlay').classList.remove('active');
      });
    } catch (e) {
      this.toast('Error al iniciar cámara', 'error');
      this.closeScannerOverlay();
    }
  }

  _zonePointIds(zonePoints) {
    return zonePoints.map(p => p.id);
  }

  // Navigate to next zone after completing current one
  // Skip IBRA QR scanning — just close modal and move on
  skipZoneIBRA() {
    this.toast('Zona sin QR IBRA — continuando', 'info');
    this.nextZone();
  }

  async nextZone() {
    document.getElementById('zoneCompleteModal').classList.remove('active');

    const points = await pixDB.getAllByIndex('points', 'fieldId', this.currentField.id);
    const allDone = points.every(p => p.status === 'collected');

    if (allDone) {
      // Stop tracking when all done
      if (gpsNav.isTracking) this.toggleTracking();
      this.toast('CAMPO COMPLETO! Todas las zonas muestreadas', 'success');
      gpsNav.clearTarget();
      pixMap.clearNavigationLine();
      this.isNavigating = false;
      if (this._arrivalBeepInterval) { clearInterval(this._arrivalBeepInterval); this._arrivalBeepInterval = null; }
      this._releaseWakeLock && this._releaseWakeLock().catch(() => {});
      const _ov2 = document.getElementById('mapDistOverlay'); if (_ov2) _ov2.style.display = 'none';

      // Auto-save IBRA report + track report to Downloads
      this._autoSaveFieldReports(this.currentField).catch(e => {
        console.warn('[AutoSave] Report error:', e.message);
      });

      // v3.17.3 FIX: explicit immediate cloud push on lote completion.
      // Don't wait for the 3s debounce — the técnico is hitting the final
      // button and expects the supervisor to see the work immediately.
      // Cancel any pending debounced sync to avoid a duplicate round-trip.
      if (this._cloudSyncDebounceTimer) {
        clearTimeout(this._cloudSyncDebounceTimer);
        this._cloudSyncDebounceTimer = null;
      }
      if (pixCloud && pixCloud.isEnabled && pixCloud.isEnabled() && navigator.onLine) {
        pixCloud.syncAll().then(r => {
          if (r && r.synced > 0) {
            this.toast(`✅ Datos enviados al supervisor (${r.synced} campo${r.synced > 1 ? 's' : ''})`, 'success');
          }
          if (r && r.conflicts > 0) {
            this.toast(`⚠ ${r.conflicts} muestra(s) en conflicto con otro técnico`, 'warning', 6000);
          }
          if (r && r.authFailed) {
            this.toast('⛔ Sesión nube vencida — reconfigura en Ajustes', 'error', 8000);
          }
        }).catch(e => {
          if (!String(e.message || '').includes('en progreso')) {
            this.toast('⚠ No se pudo enviar al supervisor — se reintentará cuando haya señal', 'warning');
            console.warn('[Sync] Lote-complete sync failed:', e.message);
          }
        });
      } else if (!navigator.onLine) {
        this.toast('📡 Sin señal — datos guardados, se enviarán al recuperar conexión', 'info');
      }
    } else {
      // Navigate to next zone's principal
      this.nextPoint();
    }
  }

  // ===== AUTO GPS TRACKING =====
  // Automatically start tracking when first point is collected
  _ensureTracking() {
    if (!gpsNav.isTracking && this.currentField) {
      gpsNav.startTracking();
      pixMap.startLiveTrack(); // Start real-time track drawing on map
      const btn = document.getElementById('trackBtn');
      if (btn) btn.classList.add('active');
      console.log('[App] Auto-tracking started for field:', this.currentField.name);
    }
  }

  // Speed display in nav panel
  updateSpeedDisplay() {
    const speedEl = document.getElementById('navSpeed');
    if (!speedEl) return;
    if (gpsNav.speed > 0.5) {
      speedEl.textContent = `${gpsNav.getSpeedKmh()} km/h`;
      speedEl.style.color = '#00BFA5';
    } else {
      speedEl.textContent = '';
    }
  }

  // Re-center map on user and re-enable follow
  recenterOnUser() {
    pixMap.centerOnUser();
    this.toast('Siguiendo posición GPS', 'info');
  }

  // ===== AUTO-DEPTH ADJUSTMENT (DataFarm feature) =====
  // Automatically sets depth based on last collected sample or field plan
  async autoAdjustDepth() {
    if (!this.currentField || !this.currentPoint) return;

    // Check if there are previous samples for this field to determine depth pattern
    const samples = await pixDB.getAllByIndex('samples', 'fieldId', this.currentField.id);

    // If same point has been sampled at 0-20, suggest 20-40 next
    const pointSamples = samples.filter(s => s.pointId === this.currentPoint.id);
    const usedDepths = pointSamples.map(s => s.depth);

    const depthSequence = ['0-20', '20-40', '40-60', '60-80', '80-100'];
    let suggestedDepth = '0-20'; // default

    // Find first depth not yet sampled at this point
    for (const d of depthSequence) {
      if (!usedDepths.includes(d)) {
        suggestedDepth = d;
        break;
      }
    }

    // If all depths taken, use most common depth from other points in field
    if (usedDepths.length >= depthSequence.length && samples.length > 0) {
      const depthCounts = {};
      for (const s of samples) {
        depthCounts[s.depth] = (depthCounts[s.depth] || 0) + 1;
      }
      suggestedDepth = Object.entries(depthCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || '0-20';
    }

    // Apply auto-depth
    const depthBtn = document.querySelector(`.depth-chip[data-depth="${suggestedDepth}"]`);
    if (depthBtn) {
      this.selectDepth(depthBtn, suggestedDepth);
    }

    return suggestedDepth;
  }

  // User menu (logout, user info)
  showUserMenu() {
    const user = pixAuth.currentUser;
    if (!user) return;

    // Remove existing menu
    const existing = document.getElementById('userMenuPopup');
    if (existing) { existing.remove(); return; }

    const popup = document.createElement('div');
    popup.id = 'userMenuPopup';
    popup.style.cssText = 'position:fixed;top:56px;right:8px;z-index:99999;background:#1a2744;border:1px solid rgba(127,214,51,0.2);border-radius:14px;padding:16px;min-width:220px;box-shadow:0 8px 32px rgba(0,0,0,0.5);font-family:Inter,sans-serif;';
    popup.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;padding-bottom:12px;border-bottom:1px solid rgba(255,255,255,0.08)">
        <div style="width:40px;height:40px;border-radius:50%;background:linear-gradient(135deg,#7FD633,#0d9488);display:flex;align-items:center;justify-content:center;color:white;font-weight:700;font-size:16px">${escH((user.name || 'U')[0].toUpperCase())}</div>
        <div>
          <div style="color:white;font-size:14px;font-weight:600">${escH(user.name)}</div>
          <div style="color:#94a3b8;font-size:11px">${escH(user.email || '')}</div>
          <div style="color:#7FD633;font-size:10px;font-weight:600;text-transform:uppercase">${pixAuth.getRoleLabel(user.role)}</div>
        </div>
      </div>
      <button onclick="pixAuth.logout()" style="width:100%;padding:12px;border-radius:10px;border:1px solid rgba(239,68,68,0.3);background:rgba(239,68,68,0.1);color:#ef4444;font-size:14px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;font-family:Inter,sans-serif">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px;height:18px"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/></svg>
        Cerrar Sesion
      </button>
    `;

    document.body.appendChild(popup);

    // Close when clicking outside (use requestAnimationFrame to avoid same-tick trigger)
    const closeHandler = (e) => {
      const pill = document.getElementById('userPill');
      if (!popup.contains(e.target) && (!pill || !pill.contains(e.target))) {
        popup.remove();
        document.removeEventListener('click', closeHandler, true);
      }
    };
    requestAnimationFrame(() => document.addEventListener('click', closeHandler, true));
  }

  // Navigate to next pending
  // ===== ZONE-AWARE NAVIGATION =====
  // Guides: principal first → subs in order → zone QR → next zone

  // Detect point type from various nomenclatures
  _detectPointType(point) {
    const tipo = point.tipo || (point.properties && point.properties.tipo) || '';
    const name = (point.name || point.id || '').toLowerCase();

    // Explicit tipo field
    if (tipo === 'principal' || tipo === 'main' || tipo === 'ppal') return 'principal';
    if (tipo === 'submuestra' || tipo === 'sub' || tipo === 'subsample') return 'submuestra';

    // Name patterns: P1, P2, P3 (no dash/sub suffix) = principal
    // P1-S1, P1-S2, P1_S1, P1.S1, P1-Sub1, P1_sub1 = submuestra
    if (/^p\d+$/i.test(name)) return 'principal';
    if (/^p\d+[-_.](s|sub)\d+/i.test(name)) return 'submuestra';

    // DataFarm: "A1", "A2" = principal; "A1-1", "A1-2" = submuestra
    if (/^a\d+$/i.test(name)) return 'principal';
    if (/^a\d+[-_.]\d+/i.test(name)) return 'submuestra';

    // IBRA: "001", "002" = principal; "001-A", "001-B" = submuestra
    if (/^\d{2,4}$/.test(name)) return 'principal';
    if (/^\d{2,4}[-_.][a-z]/i.test(name)) return 'submuestra';

    // Generic: names with "-S", "-Sub", "_sub" = submuestra
    if (/[-_](s|sub|sm|submuestra|subsample)/i.test(name)) return 'submuestra';

    // Default: if point has a parent field, it's a submuestra
    if (point.parent || (point.properties && point.properties.parent)) return 'submuestra';

    return 'principal';
  }

  // Detect zone number from various nomenclatures
  // 3.1 FIX: Enhanced zone detection — searches multiple property names + numeric extraction
  _detectZone(point) {
    // Explicit zona field (set during import or manual assignment)
    if (point.zona) return point.zona;

    // Search in properties object — common field names across GIS software
    if (point.properties) {
      const p = point.properties;
      const zoneVal = p.zona || p.zone || p.Zone || p.ZONA || p.ZONE
        || p.management_zone || p.ManagementZone || p.mz
        || p.ambiente || p.Ambiente || p.AMBIENTE
        || p.clase || p.class || p.CLASS;
      if (zoneVal != null) {
        const parsed = parseInt(zoneVal);
        if (!isNaN(parsed)) return parsed;
        // Non-numeric zone identifier (e.g., "Alta", "ZoneA") — return as string
        return String(zoneVal);
      }
    }

    const name = (point.name || point.id || '');

    // P1-S3 → zone 1, P2-S5 → zone 2
    const pMatch = name.match(/^P(\d+)/i);
    if (pMatch) return parseInt(pMatch[1]);

    // A1-3 → zone 1, A2-5 → zone 2
    const aMatch = name.match(/^A(\d+)/i);
    if (aMatch) return parseInt(aMatch[1]);

    // "Zona1", "Zona_2", "Zone-3" patterns
    const zonaMatch = name.match(/zona[_\s-]?(\d+)/i);
    if (zonaMatch) return parseInt(zonaMatch[1]);

    // Generic trailing number: "MU5" → 5, "Unit3" → 3
    const trailingNum = name.match(/(\d+)$/);
    if (trailingNum && parseInt(trailingNum[1]) <= 50) return parseInt(trailingNum[1]);

    return 1; // default zone 1
  }

  // Get subsample order number for sorting
  _getSubOrder(point) {
    const name = (point.name || point.id || '');
    // P1-S3 → 3, P2-S10 → 10
    const sMatch = name.match(/[-_.][sS](?:ub)?(\d+)/);
    if (sMatch) return parseInt(sMatch[1]);
    // A1-3 → 3
    const aMatch = name.match(/[-_.](\d+)$/);
    if (aMatch) return parseInt(aMatch[1]);
    return 999;
  }

  // NEAREST-NEIGHBOR point navigation: always go to closest pending point
  // v3.17: wrapped in try/catch so a DB index/schema issue doesn't soft-lock
  // the app with a silent uncaught error in the field.
  async nextPoint() {
    try {
      if (!this.currentField) return;
      const points = await pixDB.getAllByIndex('points', 'fieldId', this.currentField.id);

      const pending = points.filter(p => p.status !== 'collected');
      if (pending.length === 0) {
        this.toast('Todos los puntos recolectados!', 'success');
        // Release wake-lock so phone can sleep normally — nothing left to navigate to.
        this._releaseWakeLock && this._releaseWakeLock().catch(() => {});
        return;
      }

      // If we have GPS, sort by distance to current position (nearest first)
      if (gpsNav.currentPosition) {
        const pos = gpsNav.currentPosition;
        pending.sort((a, b) => {
          const distA = gpsNav.distanceTo(pos.lat, pos.lng, a.lat, a.lng);
          const distB = gpsNav.distanceTo(pos.lat, pos.lng, b.lat, b.lng);
          return distA - distB;
        });
      }

      const nearest = pending[0];
      const zona = this._detectZone(nearest);
      const type = this._detectPointType(nearest);
      const dist = gpsNav.currentPosition
        ? Math.round(gpsNav.distanceTo(gpsNav.currentPosition.lat, gpsNav.currentPosition.lng, nearest.lat, nearest.lng))
        : '?';

      this.onPointClick(nearest);

      const remaining = pending.length - 1;
      const label = type === 'principal' ? 'Principal' : 'Sub';
      this.toast(`${label} ${nearest.name} (Zona ${zona}) — ${dist}m — faltan ${remaining}`, 'success');
    } catch (e) {
      console.error('[App] nextPoint error:', e);
      this.toast('Error seleccionando próximo punto: ' + (e.message || 'desconocido'), 'error');
    }
  }

  // Delete project
  // A11 FIX: Also delete service orders + tracks associated with the project
  // Silent delete (no confirm) — used by duplicate replacement
  async deleteProjectSilent(projectId) {
    const project = await pixDB.get('projects', projectId);
    const projectName = project ? project.name : null;
    const fields = await pixDB.getAllByIndex('fields', 'projectId', projectId);
    for (const f of fields) {
      const points = await pixDB.getAllByIndex('points', 'fieldId', f.id);
      for (const p of points) await pixDB.delete('points', p.id);
      const samples = await pixDB.getAllByIndex('samples', 'fieldId', f.id);
      for (const s of samples) await pixDB.delete('samples', s.id);
      const tracks = await pixDB.getAllByIndex('tracks', 'fieldId', f.id);
      for (const t of tracks) await pixDB.delete('tracks', t.id);
      await pixDB.delete('fields', f.id);
      // v3.17.3: also remove the cloud field_syncs row so it disappears
      // from the supervisor dashboard. Non-blocking: local delete already done.
      if (projectName && f.name && typeof pixCloud !== 'undefined' && pixCloud.isEnabled && pixCloud.isEnabled()) {
        pixCloud.deleteFieldSync(projectName, f.name).catch(() => {});
      }
    }
    const orders = await pixDB.getAllByIndex('serviceOrders', 'projectId', projectId);
    for (const o of orders) await pixDB.delete('serviceOrders', o.id);
    await pixDB.delete('projects', projectId);
  }

  async deleteProject(projectId) {
    const ok = await pixModal.confirm('Eliminar Proyecto', '¿Eliminar este proyecto y todos sus datos? Esta accion no se puede deshacer.');
    if (!ok) return;

    await this.deleteProjectSilent(projectId);
    this.currentProject = null;
    this.currentField = null;
    pixMap && pixMap.clearAll && pixMap.clearAll();
    this.loadProjects();
    this.toast('Proyecto eliminado', '');
  }

  // Delete a single field and all its data (points, samples, tracks)
  async deleteField(fieldId) {
    const field = await pixDB.get('fields', fieldId);
    const fieldName = field ? field.name : 'Campo';
    const ok = await pixModal.confirm('Eliminar Campo', `¿Eliminar "${fieldName}" y todos sus puntos?`);
    if (!ok) return;

    try {
      // v3.17.3: capture project name BEFORE deleting field, for cloud cleanup
      let projectName = null;
      if (field && field.projectId) {
        const proj = await pixDB.get('projects', field.projectId);
        projectName = proj ? proj.name : null;
      }
      // Delete all points of this field
      const points = await pixDB.getAllByIndex('points', 'fieldId', fieldId);
      for (const p of points) await pixDB.delete('points', p.id);
      // Delete all samples of this field
      const samples = await pixDB.getAllByIndex('samples', 'fieldId', fieldId);
      for (const s of samples) await pixDB.delete('samples', s.id);
      // Delete all tracks of this field
      const tracks = await pixDB.getAllByIndex('tracks', 'fieldId', fieldId);
      for (const t of tracks) await pixDB.delete('tracks', t.id);
      // Delete the field itself
      await pixDB.delete('fields', fieldId);

      // v3.17.3 FIX: also remove the cloud field_syncs row so the supervisor
      // dashboard stops seeing the deleted field as "pendiente". Non-blocking.
      if (projectName && fieldName && typeof pixCloud !== 'undefined' && pixCloud.isEnabled && pixCloud.isEnabled()) {
        pixCloud.deleteFieldSync(projectName, fieldName).catch(() => {});
      }

      // If this was the current field on the map, clear it
      if (this.currentField && this.currentField.id === fieldId) {
        this.currentField = null;
        pixMap && pixMap.clearAll && pixMap.clearAll();
        document.getElementById('navPanel').style.display = 'none';
      }

      // Refresh the project view
      if (this.currentProject) {
        this.openProject(this.currentProject.id);
      } else {
        this.loadProjects();
      }
      this.toast(`"${fieldName}" eliminado`, '');
    } catch (e) {
      this.toast('Error al eliminar: ' + e.message, 'error');
    }
  }

  // Short soft beep used during the approach (5m → 3m). Single 660Hz tone,
  // 80ms long, lower gain than arrival beep so it doesn't startle.
  _playApproachBeep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 660;
      osc.type = 'sine';
      gain.gain.value = 0.15;
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.08);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.08);
      setTimeout(() => ctx.close(), 200);
    } catch (e) {
      console.warn('[Audio] Approach beep failed:', e.message);
    }
  }

  // Toast notification
  // Audible beep when arriving at sampling point (Web Audio API)
  _playArrivalBeep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      // Two-tone beep: 880Hz then 1320Hz (attention-grabbing)
      const playTone = (freq, startTime, duration) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.frequency.value = freq;
        osc.type = 'sine';
        gain.gain.value = 0.3;
        gain.gain.exponentialRampToValueAtTime(0.01, startTime + duration);
        osc.start(startTime);
        osc.stop(startTime + duration);
      };
      playTone(880, ctx.currentTime, 0.15);
      playTone(1320, ctx.currentTime + 0.2, 0.15);
      playTone(880, ctx.currentTime + 0.4, 0.15);
      // Close context after beeps
      setTimeout(() => ctx.close(), 1000);
    } catch (e) {
      console.warn('[Audio] Beep failed:', e.message);
    }
  }

  toast(message, type = '', duration = null) {
    const existing = document.querySelector('.toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;

    // Errors stay longer; success/info auto-dismiss
    const ms = duration || (type === 'error' ? 8000 : type === 'warning' ? 5000 : 3000);

    // Errors get a close button
    if (type === 'error' && !duration) {
      toast.innerHTML = `<span style="flex:1">${escH(message)}</span><button onclick="this.parentElement.remove()" style="background:none;border:none;color:inherit;font-size:18px;padding:0 0 0 12px;cursor:pointer">&times;</button>`;
      toast.style.display = 'flex';
      toast.style.alignItems = 'center';
    }

    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('show'));
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 300);
    }, ms);
  }

  showInstallBanner() {
    let banner = document.getElementById('installBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'installBanner';
      banner.style.cssText = 'position:fixed;bottom:70px;left:16px;right:16px;background:linear-gradient(135deg,#7FD633,#0d9488);color:#0F1B2D;padding:16px 20px;border-radius:16px;display:flex;align-items:center;gap:12px;z-index:9999;box-shadow:0 8px 32px rgba(0,0,0,0.4);font-family:Inter,sans-serif;';
      banner.innerHTML = `
        <div style="flex:1">
          <div style="font-weight:700;font-size:15px;">Instalar PIX Muestreo</div>
          <div style="font-size:12px;opacity:0.8;margin-top:2px;">Acceso directo + funciona sin internet</div>
        </div>
        <button onclick="app.installApp()" style="background:#0F1B2D;color:#7FD633;border:none;padding:10px 20px;border-radius:10px;font-weight:600;font-size:14px;cursor:pointer;">Instalar</button>
        <button onclick="app.hideInstallBanner()" style="background:none;border:none;color:#0F1B2D;font-size:20px;cursor:pointer;padding:4px;">&times;</button>
      `;
      document.body.appendChild(banner);
    }
    banner.style.display = 'flex';
  }

  hideInstallBanner() {
    const banner = document.getElementById('installBanner');
    if (banner) banner.style.display = 'none';
  }

  async installApp() {
    if (this.deferredInstallPrompt) {
      this.deferredInstallPrompt.prompt();
      const result = await this.deferredInstallPrompt.userChoice;
      if (result.outcome === 'accepted') {
        this.toast('Instalando PIX Muestreo...', 'success');
      }
      this.deferredInstallPrompt = null;
      this.hideInstallBanner();
    }
  }

  // ═══════════════════════════════════════════════
  // CLOUD: DEVICE REGISTRATION & ORDER PULL
  // ═══════════════════════════════════════════════

  async _getDeviceId() {
    let deviceId = await pixDB.getSetting('deviceId');
    if (!deviceId) {
      deviceId = (crypto.randomUUID && crypto.randomUUID()) ||
        'dev-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
      await pixDB.setSetting('deviceId', deviceId);
    }
    return deviceId;
  }

  async _registerDevice() {
    if (!pixCloud.isEnabled()) return;
    try {
      const deviceId = await this._getDeviceId();
      const techName = await pixDB.getSetting('collectorName') || 'Tecnico';
      let location = null;
      // Privacidad (misma regla que el heartbeat): la ubicación del técnico
      // solo se reporta mientras está muestreando o navegando a un punto.
      // Fuera de ese contexto no se pide ningún fix GPS.
      const fieldActive = (typeof _pixFieldWorkActive === 'function') ? _pixFieldWorkActive() : false;
      if (fieldActive && gpsNav.currentPosition) {
        location = { lat: gpsNav.currentPosition.lat, lng: gpsNav.currentPosition.lng };
      }
      await pixCloud.registerDevice(deviceId, techName, location);
    } catch (e) {
      console.warn('[App] Device registration:', e.message);
    }
  }

  // ── HEARTBEAT: periodic location update to Supabase (every 60s) ──
  // Battery-aware: pauses when document.hidden (screen off / app backgrounded)
  // and resumes on visibilitychange → visible. Saves ~8-12% battery/hour on
  // phones left idle with the app open.
  _startDeviceHeartbeat() {
    if (this._heartbeatTimer) return;
    const tick = async () => {
      if (document.hidden) return;            // skip while backgrounded
      if (!navigator.onLine || !pixCloud.isEnabled()) return;
      try {
        const deviceId = await this._getDeviceId();
        const techName = await pixDB.getSetting('collectorName') || 'Tecnico';
        // PRIVACIDAD: la política publicada dice que la ubicación se comparte
        // "solo al muestrear o navegar". Antes se enviaba cada 60 s con la app
        // visible, aunque el técnico no estuviera trabajando. Ahora las
        // coordenadas viajan SOLO con colecta/navegación activa; fuera de eso
        // el heartbeat sale sin ubicación (solo "estoy vivo").
        const collectOpen = !!document.getElementById('collectModal')?.classList.contains('active');
        const fieldActive = !!(this.isNavigating || (this.currentPoint && collectOpen) || gpsNav.isTracking);
        let location = null;
        if (fieldActive && gpsNav.currentPosition) {
          location = { lat: gpsNav.currentPosition.lat, lng: gpsNav.currentPosition.lng };
        }
        await pixCloud.registerDevice(deviceId, techName, location);
        if (location) {
          console.log('[Heartbeat] Location sent:', location.lat.toFixed(5), location.lng.toFixed(5));
        } else {
          console.log('[Heartbeat] Sent without location (no active navigation/collection)');
        }
      } catch (_) { /* silent */ }
    };
    this._heartbeatTimer = setInterval(tick, 60000);

    // Wire up visibility handler once — trigger an immediate tick on resume so
    // the next cloud state reflects reality without waiting 60s.
    if (!this._heartbeatVisibilityBound) {
      this._heartbeatVisibilityHandler = () => {
        if (!document.hidden) tick();
      };
      document.addEventListener('visibilitychange', this._heartbeatVisibilityHandler);
      this._heartbeatVisibilityBound = true;
    }
    console.log('[Heartbeat] Device heartbeat started (60s, paused when hidden)');
  }

  _stopDeviceHeartbeat() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this._heartbeatVisibilityBound) {
      document.removeEventListener('visibilitychange', this._heartbeatVisibilityHandler);
      this._heartbeatVisibilityBound = false;
    }
  }

  async _pullCloudOrders() {
    if (!pixCloud.isEnabled()) return;
    try {
      const techName = await pixDB.getSetting('collectorName') || '';
      // Also get cloudTechId from logged-in user for ID-based matching
      let techId = '';
      if (pixAuth.currentUser?.cloudTechId) {
        techId = pixAuth.currentUser.cloudTechId;
      }
      if (!techName && !techId) return;

      // ═══ SYNC CANCELLATIONS + DELETIONS from cloud ═══
      try {
        const localOrders = await pixDB.getAll('serviceOrders');
        const cloudLinked = localOrders.filter(o => o.cloudOrderId && o.status !== 'cancelada' && o.status !== 'completada');
        if (cloudLinked.length > 0) {
          const cloudStatuses = await pixCloud.checkOrderStatuses(cloudLinked.map(o => o.cloudOrderId));
          const cloudIdSet = new Set(cloudStatuses.map(cs => cs.id));

          for (const cs of cloudStatuses) {
            if (cs.status === 'cancelada' || cs.status === 'completada') {
              const local = cloudLinked.find(o => o.cloudOrderId === cs.id);
              if (local) {
                local.status = cs.status;
                local.updatedAt = new Date().toISOString();
                await pixDB.put('serviceOrders', local);
                console.log(`[Cloud] Order ${cs.id.slice(0, 8)}... synced → ${cs.status}`);
              }
            }
          }

          // ═══ DETECT DELETED ORDERS: local has cloudOrderId but cloud doesn't have it ═══
          for (const local of cloudLinked) {
            if (!cloudIdSet.has(local.cloudOrderId)) {
              // Order was DELETED from cloud → cancel locally
              local.status = 'cancelada';
              local.updatedAt = new Date().toISOString();
              local._deletedFromCloud = true;
              await pixDB.put('serviceOrders', local);
              console.log(`[Cloud] Order ${local.cloudOrderId.slice(0, 8)}... DELETED from cloud → cancelada locally`);
            }
          }
        }
      } catch (e) { console.warn('[Cloud] Sync cancellations:', e.message); }

      const orders = await pixCloud.pullOrders(techName, techId);
      if (!orders || orders.length === 0) {
        this.addSyncLog('☁ Sin ordenes pendientes');
        return;
      }

      // Load existing projects ONCE before loop (avoid O(n) per order)
      const existingProjects = await pixDB.getAll('projects');
      const importedOrderIds = new Set(existingProjects.filter(p => p.cloudOrderId).map(p => p.cloudOrderId));

      let imported = 0;
      let globalPointIdx = 0; // Global counter to avoid ID collisions across fields

      for (const order of orders) {
        // Skip orders already imported locally
        if (importedOrderIds.has(order.id)) continue;

        // Import order as a new project (even without field_data)
        try {
          const project = {
            name: order.project || order.title,
            client: order.client || '',
            cloudOrderId: order.id,
            orderTitle: order.title,
            orderPriority: order.priority,
            orderDeadline: order.deadline,
            createdAt: new Date().toISOString()
          };
          const projectId = await pixDB.add('projects', project);

          // Import fields and points if field_data is available
          const fields = order.field_data?.fields || [];
          // globalPointIdx declared at outer scope (line 3780) — reuse it

          // Detect management zones: multiple fields with zona property → merge into 1
          // Check field-level zona OR point-level zona properties
          const hasZonas = fields.length > 1 && fields.some(f =>
            f.zona != null || f.zone != null ||
            (f.points?.features || []).some(p => p.properties?.zona != null || p.properties?.zone != null)
          );

          if (hasZonas) {
            // MANAGEMENT ZONES MODE: merge all fields into 1 field with colored zones
            const totalArea = fields.reduce((s, f) => s + (f.area_ha || 0), 0);
            const zonasMetadata = fields.map((f, i) => {
              // Extract clase/zona from field-level, point-level, or name parsing
              const firstPt = (f.points?.features || [])[0]?.properties || {};
              const nameClase = (f.name || '').match(/Alta|Media|Baja/i)?.[0] || '';
              return {
                name: f.name || `Zona ${i + 1}`,
                clase: f.clase || f.class || firstPt.clase || firstPt.class || nameClase,
                zona: f.zona ?? f.zone ?? firstPt.zona ?? firstPt.zone ?? (i + 1),
                color: f.color || firstPt['marker-color'] || null
              };
            });

            // Build boundary FeatureCollection from all zone boundaries
            // IMPORTANT: order must match zonasMetadata array
            const boundaryFeatures = [];
            fields.forEach((f, i) => {
              if (!f.boundary) return;
              if (f.boundary.type === 'Feature') {
                boundaryFeatures.push(f.boundary);
              } else if (f.boundary.type === 'Polygon' || f.boundary.type === 'MultiPolygon') {
                // Wrap raw geometry in Feature with zone properties
                boundaryFeatures.push({
                  type: 'Feature',
                  geometry: f.boundary,
                  properties: { name: f.name, zona: f.zona ?? (i + 1), clase: f.clase || '' }
                });
              } else if (f.boundary.type === 'FeatureCollection' && f.boundary.features) {
                boundaryFeatures.push(...f.boundary.features);
              }
            });

            const mergedBoundary = boundaryFeatures.length > 0
              ? { type: 'FeatureCollection', features: boundaryFeatures }
              : null;

            const fieldId = await pixDB.add('fields', {
              projectId: projectId,
              name: order.project || order.title || 'Campo',
              area: totalArea || null,
              boundary: mergedBoundary,
              zonasMetadata: zonasMetadata,
              zones: fields.length,
              createdAt: new Date().toISOString()
            });

            // Import ALL points from ALL fields into this single field
            for (const fieldData of fields) {
              if (fieldData.points && fieldData.points.features) {
                for (const feat of fieldData.points.features) {
                  if (feat.geometry && feat.geometry.type === 'Point') {
                    const coords = feat.geometry.coordinates;
                    const props = feat.properties || {};
                    globalPointIdx++;
                    await pixDB.add('points', {
                      fieldId: fieldId,
                      name: props.name || props.pointName || `P${globalPointIdx}`,
                      lat: coords[1],
                      lng: coords[0],
                      zona: props.zona || props.zone || fieldData.zona || 1,
                      depth: props.depth || '0-20',
                      sampleType: props.sampleType || (props.tipo === 'submuestra' ? 'sub' : 'simple'),
                      status: 'pending',
                      properties: props,
                      createdAt: new Date().toISOString()
                    });
                  }
                }
              }
            }
          } else {
            // SEPARATE FIELDS MODE: each field is independent (original behavior)
            for (const fieldData of fields) {
              const field = {
                projectId: projectId,
                name: fieldData.name || 'Campo',
                area: fieldData.area_ha || null,
                boundary: fieldData.boundary || null,
                zones: fieldData.zones || 1,
                createdAt: new Date().toISOString()
              };
              const fieldId = await pixDB.add('fields', field);

              // Import sampling points from GeoJSON
              if (fieldData.points && fieldData.points.features) {
                let localIdx = 0;
                for (const feat of fieldData.points.features) {
                  if (feat.geometry && feat.geometry.type === 'Point') {
                    const coords = feat.geometry.coordinates;
                    const props = feat.properties || {};
                    localIdx++;
                    globalPointIdx++;
                    const point = {
                      fieldId: fieldId,
                      name: props.name || props.pointName || `P${localIdx}`,
                      lat: coords[1],
                      lng: coords[0],
                      zona: props.zona || props.zone || 1,
                      depth: props.depth || '0-20',
                      sampleType: props.sampleType || (props.tipo === 'submuestra' ? 'sub' : 'simple'),
                      status: 'pending',
                      createdAt: new Date().toISOString()
                    };
                    await pixDB.add('points', point);
                  }
                }
              }
            }
          }

          // Also create local serviceOrder so it appears in "Ordenes" tab
          try {
            await pixDB.add('serviceOrders', {
              projectId: projectId,
              fieldId: null,
              clientName: order.client || '',
              technicianId: pixAuth.getUserId() || null,
              serviceType: 'muestreo_suelo',
              priority: order.priority || 'media',
              status: 'pendiente',
              dueDate: order.deadline || null,
              notes: order.title + (order.description ? ' — ' + order.description : ''),
              cloudOrderId: order.id,
              createdBy: 'cloud'
            });
          } catch (soErr) {
            console.warn('[App] serviceOrder create:', soErr.message);
          }

          // Update cloud order status to 'asignada'
          if (order.status === 'pendiente') {
            await pixCloud.updateOrderStatus(order.id, 'asignada');
          }

          imported++;
          this.addSyncLog(`📋 Orden: ${order.title} (${fields.length} campos, ${globalPointIdx} puntos)`);
        } catch (orderErr) {
          console.error('[App] Import order failed:', order.id, orderErr);
          this.addSyncLog(`⚠ Error importando orden: ${order.title} — ${orderErr.message}`);
        }
      }

      if (imported > 0) {
        this.addSyncLog(`📋 ${imported} orden(es) importada(s) del Cloud`);
        this.toast(`${imported} nueva(s) orden(es) recibida(s)`, 'success');
        this.loadProjects();
      }
    } catch (e) {
      console.warn('[App] Pull orders:', e.message);
      this.addSyncLog(`☁ Error jalando ordenes: ${e.message}`);
    }
  }

  async _syncCloudCredentials() {
    if (!pixCloud.isEnabled()) return;
    try {
      // One-time cleanup: the legacy 'cloudCredentials' setting held every
      // technician's password_hash on the device. It is no longer written.
      try {
        if (await pixDB.getSetting('cloudCredentials')) await pixDB.setSetting('cloudCredentials', null);
      } catch (_) {}
      const techs = await pixCloud.pullTechnicians();
      if (techs && techs.length > 0) {
        console.log(`[Cloud] ${techs.length} technicians synced (directory only, no credentials)`);

        // Auto-match collectorName to exact full_name from cloud
        // This ensures pullOrders() eq. filter matches exactly
        let currentName = (await pixDB.getSetting('collectorName') || '').trim();
        // If collectorName empty, try to set from logged-in user
        if (!currentName && pixAuth.currentUser?.name) {
          currentName = pixAuth.currentUser.name;
          await pixDB.setSetting('collectorName', currentName);
          document.querySelectorAll('#collectorName').forEach(inp => inp.value = currentName);
          this.addSyncLog(`👤 Nombre tecnico: ${currentName}`);
        }
        if (currentName) {
          const lower = currentName.toLowerCase();
          const exactMatch = techs.find(t => (t.full_name || '').toLowerCase() === lower);
          if (exactMatch) {
            // Already exact — no change needed
          } else {
            // Try partial match (user typed first name only)
            const partial = techs.find(t =>
              (t.full_name || '').toLowerCase().includes(lower) ||
              lower.includes((t.full_name || '').toLowerCase().split(' ')[0])
            );
            if (partial) {
              await pixDB.setSetting('collectorName', partial.full_name);
              // Update visible input if present
              document.querySelectorAll('#collectorName').forEach(inp => inp.value = partial.full_name);
              console.log(`[Cloud] Auto-matched collectorName: "${currentName}" → "${partial.full_name}"`);
              this.addSyncLog(`👤 Nombre auto-corregido: ${partial.full_name}`);
            }
          }
        }
      }

      // ── Bridge cloud technicians → local IndexedDB users (directory only) ──
      // No password_hash is copied: the first login on this device must be
      // online (pix-auth Edge Function) and stores a device-local hash.
      // Existing passwordHash / role are never overwritten here (role comes
      // from the last online login, which is the authoritative source).
      for (const t of techs) {
        if (!t.username && !t.email) continue;
        const email = (t.email || t.username || '').toLowerCase().trim();
        if (!email) continue;
        try {
          const uname = (t.username || '').toLowerCase().trim();
          const allU = await pixDB.getAll('users');
          let existing = null;
          if (t.id) existing = allU.find(u => u.cloudTechId && String(u.cloudTechId) === String(t.id));
          if (!existing) existing = allU.find(u => (u.email || '').toLowerCase() === email);
          if (!existing && uname) existing = allU.find(u => (u.username || '').toLowerCase() === uname);
          if (existing) {
            let changed = false;
            if (t.full_name && t.full_name !== existing.name) {
              existing.name = t.full_name;
              changed = true;
            }
            if (uname && uname !== (existing.username || '')) {
              existing.username = uname;
              changed = true;
            }
            if (t.id && t.id !== existing.cloudTechId) {
              existing.cloudTechId = t.id;
              changed = true;
            }
            // Role: only adopt the cloud role when the user has none yet.
            if (!existing.role && t.role) {
              existing.role = t.role;
              changed = true;
            }
            if (changed) {
              existing.updatedAt = new Date().toISOString();
              existing._syncedFrom = 'cloud';
              await pixDB.putUser(existing);
            }
          } else {
            // Create local user WITHOUT credentials (passwordHash: null)
            const user = {
              id: 'cloud-' + (t.id || Date.now() + '-' + Math.random().toString(36).substr(2, 6)),
              name: t.full_name || t.username || email,
              email: email,
              username: uname,
              cloudTechId: t.id || null,
              passwordHash: null,
              role: t.role || 'tecnico',
              phone: t.phone || '',
              active: true,
              createdAt: new Date().toISOString(),
              _syncedFrom: 'cloud'
            };
            await pixDB.putUser(user);
            console.log(`[Cloud] Created local user (sin credenciales): ${user.name} (${email}) username=${user.username}`);
          }
        } catch (e) {
          console.warn(`[Cloud] User bridge failed for ${email}:`, e.message);
        }
      }

      // ── Desactivación: técnicos de la nube que ya no vienen en la lista
      // (pullTechnicians filtra active=eq.true) quedan inactivos también en
      // este dispositivo, para que el login offline sea coherente con el
      // servidor. Solo aplica a usuarios con cloudTechId; los usuarios
      // creados localmente no se tocan. Si vuelven a activarse, el bloque
      // anterior los reactiva (existing.active se pone en true).
      try {
        const cloudIds = new Set(techs.filter(t => t.id).map(t => String(t.id)));
        const allLocal = await pixDB.getAll('users');
        for (const u of allLocal) {
          if (!u.cloudTechId) continue;
          const shouldBeActive = cloudIds.has(String(u.cloudTechId));
          if (u.active !== shouldBeActive) {
            u.active = shouldBeActive;
            u.updatedAt = new Date().toISOString();
            await pixDB.putUser(u);
            console.log(`[Cloud] Usuario ${u.username || u.email}: active=${shouldBeActive} (según directorio cloud)`);
          }
        }
      } catch (e) {
        console.warn('[Cloud] Sync de estado activo:', e.message);
      }

    } catch (e) {
      console.warn('[App] Credential sync:', e.message);
    }
  }

  // ═══════════════════════════════════════════════
  // AUTO CLOUD SYNC AFTER EACH SAMPLE (v3.17.3)
  // ═══════════════════════════════════════════════
  // Called after every sample save and zone completion. Pushes field_syncs
  // rows so the supervisor dashboard sees field progress without waiting for
  // the 24h auto-sync timer or the técnico's manual "Sincronizar" tap.
  //
  // Debounced 3000ms so a fast collector saving 4 samples in 30s only
  // triggers one network round-trip. Silent failure when offline — local
  // data stays at synced=0 and the existing online-event handler will retry.
  _triggerCloudSyncDebounced() {
    if (this._cloudSyncDebounceTimer) clearTimeout(this._cloudSyncDebounceTimer);
    this._cloudSyncDebounceTimer = setTimeout(async () => {
      this._cloudSyncDebounceTimer = null;
      if (!pixCloud || !pixCloud.isEnabled || !pixCloud.isEnabled()) return;
      if (!navigator.onLine) {
        console.log('[Sync] Offline — skipping debounced cloud sync, will retry on online event');
        return;
      }
      try {
        const result = await pixCloud.syncAll();
        if (result) {
          if (result.synced > 0) {
            console.log(`[Sync] Auto-pushed ${result.synced} field(s) to Supabase`);
            this.addSyncLog && this.addSyncLog(`✅ ${result.synced} campo(s) sincronizado(s) automaticamente`);
          }
          // v3.17.4: surface multi-técnico conflicts so the user knows
          // their data was overwritten by another técnico's newer work.
          if (result.conflicts > 0) {
            this.toast(`⚠ ${result.conflicts} muestra(s) en conflicto — datos de otro técnico prevalecieron`, 'warning', 6000);
            this.addSyncLog && this.addSyncLog(`⚠ ${result.conflicts} muestra(s) sobreescrita(s) por otro técnico`);
          }
          // v3.17.4: visible auth failure — silent 401 was P1 audit finding.
          if (result.authFailed) {
            this.toast('⛔ Sesión nube vencida — reconfigura en Ajustes para sincronizar', 'error', 8000);
          }
          // v3.17.5: surface fields that hit the retry ceiling so the
          // técnico knows their work isn't reaching the dashboard and can
          // tap "Reintentar fallidos" once the underlying issue is resolved.
          if (result.permanentlyFailed > 0) {
            const names = (result.stuckFields || []).join(', ');
            const more = result.permanentlyFailed > (result.stuckFields || []).length;
            this.toast(
              `⚠ ${result.permanentlyFailed} campo(s) bloqueados tras varios reintentos: ${names}${more ? '...' : ''} — usa "Reintentar fallidos" en Sincronización`,
              'warning',
              8000
            );
            this.addSyncLog && this.addSyncLog(`⚠ ${result.permanentlyFailed} campo(s) bloqueados — requieren reintento manual`);
          }
        }
      } catch (e) {
        // "Sync ya en progreso" is benign — manual or 24h sync already running
        if (!String(e.message || '').includes('en progreso')) {
          console.warn('[Sync] Auto-sync after sample failed:', e.message);
          // v3.18.1: was silent — técnico had no clue the supervisor was
          // not seeing their muestra. Now show a discrete toast so the
          // técnico can choose to manually retry from Sincronización.
          this.toast('⚠ Sync nube tras muestra: ' + (e.message || 'error'), 'warning', 4500);
          this.addSyncLog && this.addSyncLog(`☁ Sync post-muestra falló: ${e.message || 'desconocido'}`);
        }
      }
    }, 3000);
  }

  // ═══════════════════════════════════════════════
  // AUTO ORDER STATUS — asignada → en_progreso → completada
  // ═══════════════════════════════════════════════

  // Called after each sample save: if field belongs to a cloud order, mark en_progreso
  async _autoUpdateOrderStatus(fieldId, targetStatus) {
    if (!pixCloud.isEnabled()) return;
    try {
      const field = await pixDB.get('fields', fieldId);
      if (!field) return;
      const project = await pixDB.get('projects', field.projectId);
      if (!project || !project.cloudOrderId) return; // Not a cloud order

      // Only transition forward: pendiente → asignada → en_progreso
      // Avoid redundant API calls by checking locally cached status
      const cachedStatus = project._cloudStatus || 'asignada';
      if (cachedStatus === 'en_progreso' || cachedStatus === 'completada') return;

      await pixCloud.updateOrderStatus(project.cloudOrderId, targetStatus);
      project._cloudStatus = targetStatus;
      await pixDB.put('projects', project);
      this.addSyncLog(`📋 Orden "${project.orderTitle || project.name}" → ${targetStatus}`);
      console.log(`[Cloud] Order ${project.cloudOrderId} → ${targetStatus}`);
    } catch (e) {
      console.warn('[App] Auto order status:', e.message);
    }
  }

  // Called when a field is 100% complete: check if ALL fields in the order are done
  async _autoCheckOrderComplete(field) {
    if (!pixCloud.isEnabled() || !field) return;
    try {
      const project = await pixDB.get('projects', field.projectId);
      if (!project || !project.cloudOrderId) return;
      if (project._cloudStatus === 'completada') return;

      // Check all fields in this project
      const allFields = await pixDB.getAllByIndex('fields', 'projectId', project.id);
      let allFieldsComplete = true;

      for (const f of allFields) {
        const points = await pixDB.getAllByIndex('points', 'fieldId', f.id);
        if (points.length === 0 || !points.every(p => p.status === 'collected')) {
          allFieldsComplete = false;
          break;
        }
      }

      if (allFieldsComplete) {
        await pixCloud.updateOrderStatus(project.cloudOrderId, 'completada');
        project._cloudStatus = 'completada';
        await pixDB.put('projects', project);
        this.addSyncLog(`✅ Orden "${project.orderTitle || project.name}" → completada`);
        this.toast('Orden completada! Todos los campos muestreados.', 'success');
        console.log(`[Cloud] Order ${project.cloudOrderId} → completada`);
      }
    } catch (e) {
      console.warn('[App] Auto order complete check:', e.message);
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // AUTO-COMPLETE ORDER: checks field completion after EVERY sample
  // Updates BOTH local IndexedDB order AND cloud order
  // ═══════════════════════════════════════════════════════════════
  async _checkAndCompleteOrder(field) {
    if (!field) return;
    try {
      // Check if ALL points in this field are collected
      const allPoints = await pixDB.getAllByIndex('points', 'fieldId', field.id);
      if (allPoints.length === 0) return;
      const allCollected = allPoints.every(p => p.status === 'collected');
      if (!allCollected) return;

      console.log(`[App] Field "${field.name}" 100% complete — checking orders...`);

      // Also check all OTHER fields in the same project
      const project = await pixDB.get('projects', field.projectId);
      if (!project) return;

      const allFields = await pixDB.getAllByIndex('fields', 'projectId', project.id);
      let allFieldsDone = true;
      for (const f of allFields) {
        const pts = await pixDB.getAllByIndex('points', 'fieldId', f.id);
        if (pts.length === 0 || !pts.every(p => p.status === 'collected')) {
          allFieldsDone = false;
          break;
        }
      }

      if (!allFieldsDone) {
        console.log('[App] Not all fields complete yet, skipping auto-complete');
        return;
      }

      // ═══ UPDATE LOCAL SERVICE ORDER ═══
      const allOrders = await pixDB.getAll('serviceOrders');
      const matchingOrders = allOrders.filter(o =>
        (o.projectId === project.id || o.fieldId === field.id) &&
        o.status !== 'completada' && o.status !== 'cancelada'
      );

      for (const order of matchingOrders) {
        order.status = 'completada';
        order.completedAt = new Date().toISOString();
        order.updatedAt = new Date().toISOString();
        await pixDB.put('serviceOrders', order);
        console.log(`[App] Local order ${order.id} → completada`);

        // Sync to cloud if linked
        if (pixCloud.isEnabled() && order.cloudOrderId) {
          try {
            await pixCloud.updateOrderStatus(order.cloudOrderId, 'completada');
          } catch (e) { console.warn('[App] Cloud order complete:', e.message); }
        }
      }

      // ═══ UPDATE CLOUD ORDER VIA PROJECT LINK ═══
      if (pixCloud.isEnabled() && project.cloudOrderId && project._cloudStatus !== 'completada') {
        try {
          await pixCloud.updateOrderStatus(project.cloudOrderId, 'completada');
          project._cloudStatus = 'completada';
          await pixDB.put('projects', project);
        } catch (e) { console.warn('[App] Cloud project order:', e.message); }
      }

      if (matchingOrders.length > 0) {
        this.toast('Orden de servicio completada automaticamente!', 'success');
        this.addSyncLog(`✅ Orden completada: ${project.name} — todos los campos muestreados`);
      }
    } catch (e) {
      console.warn('[App] _checkAndCompleteOrder:', e.message);
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // AUTO-COMPLETE ALL FINISHED ORDERS after sync
  // Scans all local orders with status pendiente/en_progreso
  // and checks if their linked field has 100% collected points
  // ═══════════════════════════════════════════════════════════════
  async _autoCompleteFinishedOrders() {
    try {
      const allOrders = await pixDB.getAll('serviceOrders');
      const activeOrders = allOrders.filter(o =>
        o.status === 'pendiente' || o.status === 'en_progreso' || o.status === 'asignada'
      );
      if (activeOrders.length === 0) return;

      let completed = 0;
      for (const order of activeOrders) {
        let allDone = false;

        if (order.projectId) {
          // Check all fields in this project
          const fields = await pixDB.getAllByIndex('fields', 'projectId', order.projectId);
          if (fields.length > 0) {
            allDone = true;
            for (const f of fields) {
              const pts = await pixDB.getAllByIndex('points', 'fieldId', f.id);
              if (pts.length === 0 || !pts.every(p => p.status === 'collected')) {
                allDone = false;
                break;
              }
            }
          }
        } else if (order.fieldId) {
          // Single field order
          const pts = await pixDB.getAllByIndex('points', 'fieldId', order.fieldId);
          if (pts.length > 0 && pts.every(p => p.status === 'collected')) {
            allDone = true;
          }
        }

        if (allDone) {
          order.status = 'completada';
          order.completedAt = new Date().toISOString();
          order.updatedAt = new Date().toISOString();
          await pixDB.put('serviceOrders', order);
          console.log(`[App] Order auto-completed: ${order.notes || order.id}`);

          // Sync to cloud
          if (pixCloud.isEnabled() && order.cloudOrderId) {
            try {
              await pixCloud.updateOrderStatus(order.cloudOrderId, 'completada');
            } catch (e) { /* silent */ }
          }
          completed++;
        }
      }

      if (completed > 0) {
        this.addSyncLog(`✅ ${completed} orden(es) completada(s) automaticamente`);
      }
    } catch (e) {
      console.warn('[App] _autoCompleteFinishedOrders:', e.message);
    }
  }
}

// Global install prompt reference
let deferredInstallPrompt = null;
let appIsInstalled = false;

// Check if running inside APK (WebViewAssetLoader) or installed as PWA
if (window.location.origin.includes('appassets.androidplatform.net') ||
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone) {
  appIsInstalled = true;
}

// Carga bajo demanda de librerías pesadas (html2pdf ~900 KB, html5-qrcode
// ~375 KB) que antes se cargaban síncronamente en cada arranque aunque el
// técnico nunca generara un reporte ni escaneara. Idempotente: una misma URL
// se inyecta una sola vez y las llamadas concurrentes comparten la promesa.
// Offline: el SW precachea estas rutas (STATIC_ASSETS) y las sirve cache-first.
const _loadedScripts = new Map();
function loadScriptOnce(src) {
  if (_loadedScripts.has(src)) return _loadedScripts.get(src);
  const p = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing && existing.dataset.loaded === '1') return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => { s.dataset.loaded = '1'; resolve(); };
    s.onerror = () => {
      _loadedScripts.delete(src); // permitir reintento
      s.remove();
      reject(new Error('No se pudo cargar ' + src));
    };
    document.head.appendChild(s);
  });
  _loadedScripts.set(src, p);
  return p;
}
window.loadScriptOnce = loadScriptOnce;

// Aviso no bloqueante de nueva versión. Antes: location.reload() automático
// en `controllerchange` → podía recargar en medio de una colecta/navegación
// y perder el formulario. Ahora: banner "Actualizar" y recarga solo al pulsar;
// si hay colecta o navegación activa, el aviso se difiere hasta que termine.
function _pixFieldWorkActive() {
  try {
    const a = (typeof app !== 'undefined') ? app : null;
    const collectOpen = !!document.getElementById('collectModal')?.classList.contains('active');
    return !!(a && (a.isNavigating || (a.currentPoint && collectOpen)));
  } catch (_) { return false; }
}
function pixShowUpdateBanner() {
  if (document.getElementById('pixUpdateBanner')) return;
  const bar = document.createElement('div');
  bar.id = 'pixUpdateBanner';
  bar.setAttribute('role', 'status');
  bar.style.cssText = 'position:fixed;left:50%;bottom:calc(16px + env(safe-area-inset-bottom));transform:translateX(-50%);' +
    'z-index:99999;background:#0F1B2D;color:#fff;padding:10px 14px;border-radius:12px;font:15px/1.3 system-ui,sans-serif;' +
    'box-shadow:0 4px 16px rgba(0,0,0,.35);display:flex;gap:12px;align-items:center;max-width:calc(100vw - 32px)';
  const txt = document.createElement('span');
  txt.textContent = 'Nueva versión disponible';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Actualizar';
  btn.style.cssText = 'background:#22c55e;color:#fff;border:0;border-radius:8px;padding:8px 14px;font-weight:600;font-size:15px;cursor:pointer';
  btn.onclick = () => location.reload();
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '✕';
  close.setAttribute('aria-label', 'Cerrar');
  close.style.cssText = 'background:transparent;color:#cbd5e1;border:0;font-size:18px;cursor:pointer;padding:0 4px';
  close.onclick = () => bar.remove();
  bar.append(txt, btn, close);
  document.body.appendChild(bar);
}
let _pixUpdatePending = false;
let _pixUpdatePollTimer = null;
function pixNotifyUpdateAvailable() {
  _pixUpdatePending = true;
  if (!_pixFieldWorkActive()) { pixShowUpdateBanner(); return; }
  // Colecta/navegación en curso: re-chequear cada 30 s hasta que termine.
  if (_pixUpdatePollTimer) return;
  _pixUpdatePollTimer = setInterval(() => {
    if (!_pixUpdatePending) { clearInterval(_pixUpdatePollTimer); _pixUpdatePollTimer = null; return; }
    if (!_pixFieldWorkActive()) {
      clearInterval(_pixUpdatePollTimer); _pixUpdatePollTimer = null;
      pixShowUpdateBanner();
    }
  }, 30000);
}

// Register SW with update check on every load
if ('serviceWorker' in navigator) {
  const base = location.pathname.replace(/\/[^/]*$/, '/');
  const swPath = base + 'sw.js';
  const swScope = base;
  // Si no había SW controlando, el primer `controllerchange` es la instalación
  // inicial (clients.claim), no una actualización → no avisar.
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register(swPath, { scope: swScope })
    .then(reg => {
      console.log('SW registered:', reg.scope);
      reg.update();
    })
    .catch(e => console.log('SW error:', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; } // primera instalación
    console.log('[SW] Nueva versión activa — esperando confirmación del usuario para recargar');
    pixNotifyUpdateAvailable();
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  // Show auto-install button if install overlay is visible
  const autoBtn = document.getElementById('autoInstallBtn');
  if (autoBtn) autoBtn.style.display = 'block';
});

window.addEventListener('appinstalled', () => {
  appIsInstalled = true;
  deferredInstallPrompt = null;
  const autoBtn = document.getElementById('autoInstallBtn');
  if (autoBtn) autoBtn.style.display = 'none';
  // Auto-continue to app after install
  showApp();
});

// Init app
const app = new PixApp();
let _preLoginSyncPromise = null; // Resolves when cloud credential sync finishes (or fails)

document.addEventListener('DOMContentLoaded', async () => {
  try {
    // Init DB first (needed for auth + telemetry DSN lookup + crypto-vault)
    await pixDB.init();
    await pixDB.migrateToV3();

    // Unlock the at-rest vault with the device secret BEFORE any file read
    // path runs. If unlock fails (old browser without SubtleCrypto?), db.js
    // transparently falls back to plaintext — no data loss, only degraded
    // at-rest protection. We log it so Sentry can surface the trend.
    try {
      if (window.pixVault && !window.pixVault.isUnlocked()) {
        await window.pixVault.unlock(null);
      }
    } catch (e) {
      console.warn('[Boot] Vault unlock failed — at-rest encryption disabled:', e && e.message);
    }

    // Telemetry: fire-and-forget. pixTelemetry handles opt-out + missing-DSN
    // internally and falls back to a no-op. We do NOT block boot on this —
    // a slow CDN must not delay the login screen.
    try { if (window.pixTelemetry) window.pixTelemetry.init(); } catch (_) {}

    // Try restore session
    const restored = await pixAuth.init();
    if (!restored) {
      // ── PRE-LOGIN: sync cloud credentials so dashboard-created technicians can login ──
      // Runs in background while login screen is visible — non-blocking
      _preLoginSyncPromise = _preLoginCloudSync();
      document.getElementById('loginOverlay').style.display = 'flex';
      return;
    }

    // Already authenticated
    if (appIsInstalled) {
      showApp();
    } else {
      const skippedInstall = sessionStorage.getItem('pix_muestreo_skip_install');
      if (skippedInstall) {
        showApp();
      } else {
        showInstallScreen();
      }
    }
  } catch (e) {
    console.error('[Boot] Fatal error during initialization:', e);
    // Show login overlay as fallback so user can at least see something
    const overlay = document.getElementById('loginOverlay');
    if (overlay) overlay.style.display = 'flex';
    const errEl = document.getElementById('loginError');
    if (errEl) { errEl.textContent = 'Error al iniciar. Intente recargar la pagina.'; errEl.style.display = 'block'; }
  }
});

function showInstallScreen() {
  document.getElementById('loginOverlay').style.display = 'none';
  document.getElementById('installOverlay').style.display = 'flex';
  // If beforeinstallprompt already fired, show the auto button
  if (deferredInstallPrompt) {
    const autoBtn = document.getElementById('autoInstallBtn');
    if (autoBtn) autoBtn.style.display = 'block';
  }
}

let _showAppCalled = false; // Guard: prevent duplicate intervals on multiple showApp() calls
function showApp() {
  const loginOv = document.getElementById('loginOverlay');
  const installOv = document.getElementById('installOverlay');
  if (loginOv) loginOv.style.display = 'none';
  if (installOv) installOv.style.display = 'none';
  try {
    app.init().then(() => {
      app.applyRolePermissions();
    }).catch(e => console.error('[showApp] init error:', e));
  } catch (e) {
    console.error('[showApp] Error during init:', e);
  }

  // Guard: only register intervals ONCE (showApp can be called from multiple paths)
  if (_showAppCalled) return;
  _showAppCalled = true;

  // Background user sync from API (primary) or Drive (fallback) — non-blocking
  setTimeout(async () => {
    try {
      const result = await pixAuth.syncUsersFromAPI();
      if (result.synced > 0) {
        app.toast(`Usuarios sincronizados (${result.source}): ${result.created || 0} nuevos, ${result.updated || 0} actualizados`, 'info');
      }
    } catch (e) {
      console.warn('[App] Background user sync skipped:', e.message);
    }
  }, 2000);

  // Periodic sync every 60 seconds (only when online — saves battery in field)
  setInterval(async () => {
    if (!navigator.onLine) return;
    try { await pixAuth.syncUsersFromAPI(); } catch (_) {}
    // Also pull new orders from cloud every 60s
    try { if (pixCloud.isEnabled()) await app._pullCloudOrders(); } catch (_) {}
  }, 60000);
}

function skipInstall() {
  sessionStorage.setItem('pix_muestreo_skip_install', 'true');
  showApp();
}

// Auto-install using beforeinstallprompt
async function pixInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const result = await deferredInstallPrompt.userChoice;
    if (result.outcome === 'accepted') {
      const autoBtn = document.getElementById('autoInstallBtn');
      if (autoBtn) autoBtn.textContent = '✓ Instalando...';
    }
    deferredInstallPrompt = null;
  }
}

// ── PRE-LOGIN: Sync cloud credentials before user attempts login ──
// This bridges technicians created in the web Dashboard → local IndexedDB
// so they can log in on the APK immediately (no need to sync manually first)
async function _preLoginCloudSync() {
  try {
    await pixCloud.init();
    if (!pixCloud.isEnabled()) return;

    // Race against 8s timeout — don't block login screen forever on bad network
    const techs = await Promise.race([
      pixCloud.pullTechnicians(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000))
    ]);

    if (!techs || techs.length === 0) return;

    // One-time cleanup of the legacy setting that cached password hashes
    try {
      if (await pixDB.getSetting('cloudCredentials')) await pixDB.setSetting('cloudCredentials', null);
    } catch (_) {}

    // Bridge cloud technicians → local IndexedDB users (directory only).
    // No password_hash is copied; passwordHash/role of existing users are
    // left untouched (the online login is the authoritative source).
    let synced = 0;
    const allU = await pixDB.getAll('users');
    for (const t of techs) {
      const email = (t.email || t.username || '').toLowerCase().trim();
      if (!email) continue;
      try {
        const uname = (t.username || '').toLowerCase().trim();
        let existing = null;
        if (t.id) existing = allU.find(u => u.cloudTechId && String(u.cloudTechId) === String(t.id));
        if (!existing) existing = allU.find(u => (u.email || '').toLowerCase() === email);
        if (!existing && uname) existing = allU.find(u => (u.username || '').toLowerCase() === uname);
        if (!existing) {
          const user = {
            id: 'cloud-' + (t.id || Date.now() + '-' + Math.random().toString(36).substr(2, 6)),
            name: t.full_name || t.username || email,
            email: email,
            username: uname,
            cloudTechId: t.id || null,
            passwordHash: null,
            role: t.role || 'tecnico',
            phone: t.phone || '',
            active: true,
            createdAt: new Date().toISOString(),
            _syncedFrom: 'cloud'
          };
          await pixDB.putUser(user);
          allU.push(user);
          synced++;
        } else {
          let changed = false;
          if (t.full_name && t.full_name !== existing.name) { existing.name = t.full_name; changed = true; }
          if (!existing.role && t.role) { existing.role = t.role; changed = true; }
          if (uname && uname !== (existing.username || '')) { existing.username = uname; changed = true; }
          if (t.id && t.id !== existing.cloudTechId) { existing.cloudTechId = t.id; changed = true; }
          if (changed) {
            existing._syncedFrom = 'cloud';
            existing.updatedAt = new Date().toISOString();
            await pixDB.putUser(existing);
            synced++;
          }
        }
      } catch (e) { /* skip individual user errors */ }
    }
    if (synced > 0) console.log(`[Boot] Pre-login: synced ${synced} technicians from Cloud`);
  } catch (e) {
    // Non-fatal — offline or timeout, user still logs in with local credentials
    console.warn('[Boot] Pre-login cloud sync skipped:', e.message);
  }
}

// Login handler (multi-user)
async function pixAuthLogin() {
  const email = document.getElementById('loginEmail').value;
  const pass = document.getElementById('loginPass').value;
  const loginBtn = document.getElementById('loginBtn');
  const loginError = document.getElementById('loginError');

  if (!email || !pass) {
    loginError.textContent = 'Ingrese email y contrasena';
    loginError.style.display = 'block';
    return;
  }

  // Show loading state
  if (loginBtn) {
    loginBtn.disabled = true;
    loginBtn.textContent = 'Verificando...';
  }

  // Wait for pre-login cloud sync if still running (max 8s, usually <2s)
  if (_preLoginSyncPromise) {
    try {
      if (loginBtn) loginBtn.textContent = 'Sincronizando...';
      await _preLoginSyncPromise;
    } catch (e) { /* timeout ok */ }
    _preLoginSyncPromise = null;
  }

  try {
    const user = await pixAuth.login(email, pass);
    if (user) {
      // Auto-set collectorName on login so orders sync works immediately
      const currentCollector = await pixDB.getSetting('collectorName');
      if (!currentCollector && user.name) {
        await pixDB.setSetting('collectorName', user.name);
        document.querySelectorAll('#collectorName').forEach(inp => inp.value = user.name);
      }
      loginError.style.display = 'none';
      if (appIsInstalled) {
        showApp();
      } else {
        showInstallScreen();
      }
    } else {
      loginError.textContent = 'Credenciales incorrectas. Verifica usuario y contraseña.';
      loginError.style.display = 'block';
    }
  } catch (err) {
    console.error('[Login] Error:', err);
    // pixAuth.login() throws with user-facing Spanish messages for: rate
    // limiting (local or server 429), master-key lock, biometric cancel and
    // "first login requires internet". Show them as-is; generic fallback otherwise.
    const msg = (err && err.message) || '';
    const isUserFacing = /Demasiados intentos|Primer inicio|Clave maestra|Acceso maestro/.test(msg);
    loginError.textContent = isUserFacing ? msg : 'Error de conexión. Intenta nuevamente.';
    loginError.style.display = 'block';
  } finally {
    if (loginBtn) {
      loginBtn.disabled = false;
      loginBtn.textContent = 'Ingresar';
    }
  }
}
