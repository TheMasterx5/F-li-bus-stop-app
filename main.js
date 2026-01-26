import './style.css';

// ==========================================
// CONFIGURATION
// ==========================================
const CONFIG = {
  GOOGLE_API_KEY: 'AIzaSyAlpKEeIiJpfYQ_0IVd4QPcB30INiAgFxM',
  URLS: {
    STOPS: '/gtfs/v0/stops',
    LIVE_SM: '/siri/sm/',
    LIVE_VM: '/siri/vm' 
  },
  MAP: {
    DEFAULT_POS: { lat: 60.45, lng: 22.26 },
    ZOOM: 15,
    MAX_DIST_KM: 1.0,
    MAX_MARKERS: 50,
    DEBOUNCE_MS: 300,
  },
  CACHE: {
    KEY_DATA: 'foliStopsData',
    KEY_TIME: 'foliStopsTimestamp',
    DURATION_MS: 24 * 60 * 60 * 1000 
  },
  UI: {
    WALK_SPEED_METERS_PER_MIN: 80
  },
  GEO: {
    OPTIONS: {
      enableHighAccuracy: false,
      timeout: 10000,
      maximumAge: 30000
    }
  }
};

const MAP_STYLES = [
  // Base colors - richer dark theme
  { elementType: 'geometry', stylers: [{ color: '#1c2a3a' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#1c2a3a' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#93a3b8' }] },
  // Administrative boundaries
  { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#4a6785' }] },
  // Buildings and POIs - subtle purple tint
  { featureType: 'poi', elementType: 'geometry', stylers: [{ color: '#2d3a4f' }] },
  // Parks - vibrant green
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#1a3a2a' }] },
  { featureType: 'poi.park', elementType: 'labels.text.fill', stylers: [{ color: '#6abf8a' }] },
  // Landscape/land use
  { featureType: 'landscape.man_made', elementType: 'geometry', stylers: [{ color: '#253447' }] },
  { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: '#1e3340' }] },
  // Roads - better visibility
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#3d5066' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#b8c5d6' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#536b85' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#1c2a3a' }] },
  { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#455a70' }] },
  // Water - vibrant blue
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#193b4d' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#5a9cbf' }] },
  // Show useful POIs with styled icons
  { featureType: 'poi.business', stylers: [{ visibility: 'on' }] },
  { featureType: 'poi.business', elementType: 'labels.text.fill', stylers: [{ color: '#d4a574' }] },
  { featureType: 'poi.attraction', stylers: [{ visibility: 'on' }] },
  { featureType: 'poi.attraction', elementType: 'labels.text.fill', stylers: [{ color: '#c9a0dc' }] },
  { featureType: 'poi.school', stylers: [{ visibility: 'on' }] },
  { featureType: 'poi.school', elementType: 'labels.text.fill', stylers: [{ color: '#8bb8d0' }] },
  { featureType: 'poi.medical', stylers: [{ visibility: 'on' }] },
  { featureType: 'poi.medical', elementType: 'labels.text.fill', stylers: [{ color: '#e57373' }] },
  { featureType: 'poi.sports_complex', stylers: [{ visibility: 'on' }] },
  { featureType: 'poi.sports_complex', elementType: 'labels.text.fill', stylers: [{ color: '#81c784' }] },
  { featureType: 'poi.park', stylers: [{ visibility: 'on' }] },
  // Hide government/place of worship to reduce clutter
  { featureType: 'poi.government', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.place_of_worship', stylers: [{ visibility: 'off' }] },
  // Hide default transit (we show our own bus stops)
  { featureType: 'transit.station', stylers: [{ visibility: 'off' }] },
];

let map;
let allStops = [];
let markers = [];
let userMarker = null;
let activeBusMarker = null; 
let currentRouteLine = null;
let currentDepartures = []; 
let currentStop = null;
let currentPos = CONFIG.MAP.DEFAULT_POS;
let favorites = JSON.parse(localStorage.getItem('foliFavorites')) || [];
let watchId = null;
let isMapReady = false;
let wakeLock = null;
let liveTrackingInterval = null;
let stopFetchController = null;
let liveDataController = null;
let deferredPrompt = null;

// Cached marker icons to avoid recreation on every update
const markerIconCache = new Map();

// ==========================================
// UTILITIES
// ==========================================
function debounce(func, wait) {
  let timeout;
  return function(...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), wait);
  };
}

function haptic(ms = 10) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (navigator.vibrate) navigator.vibrate(ms);
}

function handleError(context, error) {
  if (error.name === 'AbortError') return;
  console.error(`${context} Error:`, error);
}

function isConnectionSlow() {
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (conn) {
    if (conn.saveData) return true;
    if (['slow-2g', '2g', '3g'].includes(conn.effectiveType)) return true;
  }
  return false;
}

// Escape HTML to prevent XSS
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

async function fetchWithRetry(url, options = {}, retries = 3, backoff = 1000) {
  if (!navigator.onLine) {
    const statusEl = document.getElementById('network-status');
    if (statusEl) {
      statusEl.innerText = 'Offline - Using Cached Data';
      statusEl.classList.remove('hidden');
    }
    throw new Error('Offline');
  }

  // Create timeout controller if none provided
  const timeoutMs = 10000; // 10 second timeout
  const controller = options.signal ? null : new AbortController();
  const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const signal = options.signal || controller?.signal;

  try {
    const res = await fetch(url, { ...options, signal });
    if (timeoutId) clearTimeout(timeoutId);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    document.getElementById('network-status')?.classList.add('hidden');
    return res;
  } catch (err) {
    if (timeoutId) clearTimeout(timeoutId);
    if (retries > 0 && err.name !== 'AbortError') {
      const statusEl = document.getElementById('network-status');
      if (statusEl) {
        statusEl.innerText = 'Reconnecting...';
        statusEl.classList.remove('hidden');
      }
      await new Promise(r => setTimeout(r, backoff));
      return fetchWithRetry(url, options, retries - 1, backoff * 2);
    }
    throw err;
  }
}

function getDistanceFromLatLonInKm(lat1, lon1, lat2, lon2) {
  const R = 6371; 
  const dLat = (lat2 - lat1) * (Math.PI/180); 
  const dLon = (lon2 - lon1) * (Math.PI/180); 
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) + 
            Math.cos(lat1 * (Math.PI/180)) * Math.cos(lat2 * (Math.PI/180)) * 
            Math.sin(dLon/2) * Math.sin(dLon/2); 
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)); 
}

function formatDistance(km) {
  const meters = Math.round(km * 1000);
  const walkMins = Math.ceil(meters / CONFIG.UI.WALK_SPEED_METERS_PER_MIN);
  return `${meters}m · ~${walkMins} min walk`;
}

function getSkeletonHTML() {
  return Array(5).fill('').map(() => `
    <div class="skeleton-row">
      <div style="display:flex;align-items:center;">
        <div class="skeleton-box skeleton-line"></div>
        <div class="skeleton-box skeleton-dest"></div>
      </div>
      <div class="skeleton-box skeleton-time"></div>
    </div>
  `).join('');
}

function getTimeClass(minutes) {
  if (minutes <= 1) return 'urgent';
  if (minutes <= 5) return 'soon';
  return '';
}

// ==========================================
// WAKE LOCK & CLEANUP
// ==========================================
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch (err) { console.warn(err.message); }
}

function releaseWakeLock() {
  if (wakeLock !== null) {
    wakeLock.release();
    wakeLock = null;
  }
}

// Animation state for smooth bus movement
let busAnimationState = null;
let busAnimationFrameId = null;

function stopLiveTracking() {
  if (liveTrackingInterval) {
    clearTimeout(liveTrackingInterval);
    liveTrackingInterval = null;
  }
  if (busAnimationFrameId) {
    cancelAnimationFrame(busAnimationFrameId);
    busAnimationFrameId = null;
  }
  busAnimationState = null;
  if (activeBusMarker) {
    activeBusMarker.setMap(null);
    activeBusMarker = null;
  }
  if (currentRouteLine) {
    currentRouteLine.setMap(null);
    currentRouteLine = null;
  }
}

// ==========================================
// MAP INITIALIZATION
// ==========================================
window.initMap = async () => {
  map = new google.maps.Map(document.getElementById('map'), {
    center: currentPos,
    zoom: CONFIG.MAP.ZOOM,
    disableDefaultUI: true,
    zoomControl: false,
    backgroundColor: '#1a1d2e',
    clickableIcons: false,
    gestureHandling: 'greedy',
    styles: MAP_STYLES
  });

  // Pre-compute marker icons now that Maps API is loaded
  initMarkerIcons();

  map.addListener('click', () => closeSheet());
  
  // Hide buttons during map interaction
  const fabContainer = document.querySelector('.fab-container');
  let interactionTimeout = null;
  
  const hideButtons = () => {
    if (searchOverlay && !searchOverlay.classList.contains('hidden')) return;
    fabContainer?.classList.add('map-interacting');
  };
  
  const showButtons = () => {
    if (interactionTimeout) clearTimeout(interactionTimeout);
    interactionTimeout = setTimeout(() => {
      fabContainer?.classList.remove('map-interacting');
    }, 150);
  };
  
  map.addListener('dragstart', hideButtons);
  map.addListener('drag', hideButtons);
  map.addListener('dragend', showButtons);
  map.addListener('zoom_changed', () => {
    hideButtons();
    showButtons();
  });

  google.maps.event.addListenerOnce(map, 'idle', async () => {
    isMapReady = true;
    await fetchStops();
    document.getElementById('location-btn').style.display = 'flex';
    map.addListener('dragend', debounce(() => updateStopsOnMap(map.getCenter()), CONFIG.MAP.DEBOUNCE_MS));
  });
};

function loadMapsScript() {
  if (document.getElementById('google-maps-script')) return;
  const script = document.createElement('script');
  script.id = 'google-maps-script';
  script.src = `https://maps.googleapis.com/maps/api/js?key=${CONFIG.GOOGLE_API_KEY}&loading=async&libraries=marker,geometry&callback=initMap`;
  script.async = true;
  document.head.appendChild(script);
}

// ==========================================
// LIVE TRACKING & ROUTE LINES
// ==========================================
function drawRouteLine(encodedPath) {
  if (currentRouteLine) currentRouteLine.setMap(null);
  if (!google.maps.geometry) return;

  const path = google.maps.geometry.encoding.decodePath(encodedPath);
  currentRouteLine = new google.maps.Polyline({
    path, strokeColor: "#0bbbef", strokeOpacity: 0.8, strokeWeight: 5, map
  });
  
  const bounds = new google.maps.LatLngBounds();
  path.forEach(p => bounds.extend(p));
  map.fitBounds(bounds);
}

// Cubic ease-out for smooth animation
function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

// Calculate bearing between two points
function calculateBearing(lat1, lng1, lat2, lng2) {
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const lat1Rad = (lat1 * Math.PI) / 180;
  const lat2Rad = (lat2 * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(lat2Rad);
  const x = Math.cos(lat1Rad) * Math.sin(lat2Rad) - Math.sin(lat1Rad) * Math.cos(lat2Rad) * Math.cos(dLng);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

async function startLiveTracking(tripRef) {
  stopLiveTracking();

  let lastPos = null;
  let stationaryCount = 0;
  const BASE_INTERVAL = 5000;
  const MAX_INTERVAL = 15000;
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const targetFps = prefersReducedMotion ? 10 : 30;
  const frameInterval = 1000 / targetFps;
  let lastFrameTime = 0;

  // Animation loop for smooth movement
  function animateBus(timestamp) {
    if (!busAnimationState || !activeBusMarker) {
      busAnimationFrameId = requestAnimationFrame(animateBus);
      return;
    }

    // Frame rate limiting
    if (timestamp - lastFrameTime < frameInterval) {
      busAnimationFrameId = requestAnimationFrame(animateBus);
      return;
    }
    lastFrameTime = timestamp;

    const { fromLat, fromLng, toLat, toLng, startTime, duration, bearing } = busAnimationState;
    const elapsed = timestamp - startTime;
    const rawProgress = Math.min(elapsed / duration, 1);
    const progress = prefersReducedMotion ? 1 : easeOutCubic(rawProgress);

    const lat = fromLat + (toLat - fromLat) * progress;
    const lng = fromLng + (toLng - fromLng) * progress;

    activeBusMarker.setPosition({ lat, lng });
    if (bearing !== null) {
      const icon = activeBusMarker.getIcon();
      if (icon.rotation !== bearing) {
        icon.rotation = bearing;
        activeBusMarker.setIcon(icon);
      }
    }

    busAnimationFrameId = requestAnimationFrame(animateBus);
  }

  const scheduleNext = (interval) => {
    liveTrackingInterval = setTimeout(updatePosition, interval);
  };

  const updatePosition = async () => {
    try {
      const res = await fetch(CONFIG.URLS.LIVE_VM);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      let vehicle = null;
      if (data.result?.vehicles) {
        vehicle = Object.values(data.result.vehicles).find(v => v.__tripref === tripRef);
      }

      if (vehicle?.latitude && vehicle?.longitude) {
        const pos = { lat: vehicle.latitude, lng: vehicle.longitude };
        const apiBearing = vehicle.bearing || 0;

        // Check if vehicle moved (adaptive polling)
        const moved = !lastPos ||
          Math.abs(pos.lat - lastPos.lat) > 0.0001 ||
          Math.abs(pos.lng - lastPos.lng) > 0.0001;

        if (moved) {
          stationaryCount = 0;
          lastPos = pos;
        } else {
          stationaryCount++;
        }

        const nextInterval = Math.min(BASE_INTERVAL + (stationaryCount * 2000), MAX_INTERVAL);

        // Update animation state
        const now = performance.now();
        if (!busAnimationState) {
          // First position - no animation needed
          busAnimationState = {
            fromLat: pos.lat, fromLng: pos.lng,
            toLat: pos.lat, toLng: pos.lng,
            startTime: now, duration: nextInterval,
            bearing: apiBearing
          };
        } else {
          // Calculate current interpolated position as new "from"
          const elapsed = now - busAnimationState.startTime;
          const rawProgress = Math.min(elapsed / busAnimationState.duration, 1);
          const progress = prefersReducedMotion ? 1 : easeOutCubic(rawProgress);
          const currentLat = busAnimationState.fromLat + (busAnimationState.toLat - busAnimationState.fromLat) * progress;
          const currentLng = busAnimationState.fromLng + (busAnimationState.toLng - busAnimationState.fromLng) * progress;

          // Calculate bearing from movement if moved enough (~5 meters)
          const dist = getDistanceFromLatLonInKm(currentLat, currentLng, pos.lat, pos.lng) * 1000;
          const newBearing = dist > 5 ? calculateBearing(currentLat, currentLng, pos.lat, pos.lng) : busAnimationState.bearing;

          busAnimationState = {
            fromLat: currentLat, fromLng: currentLng,
            toLat: pos.lat, toLng: pos.lng,
            startTime: now, duration: nextInterval,
            bearing: newBearing !== null ? newBearing : apiBearing
          };
        }

        // Create marker on first position update
        if (!activeBusMarker) {
          activeBusMarker = new google.maps.Marker({
            position: pos, map,
            title: `Bus ${vehicle.publishedlinename || vehicle.lineref} → ${vehicle.destinationname || 'Unknown'}`,
            icon: {
              path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
              scale: 7, fillColor: "#22c55e", fillOpacity: 1,
              strokeWeight: 2, strokeColor: "white", rotation: apiBearing
            },
            zIndex: 1000
          });
          map.panTo(pos);
          // Start animation loop
          busAnimationFrameId = requestAnimationFrame(animateBus);
        }

        scheduleNext(nextInterval);
      } else {
        // Vehicle not found, retry with backoff
        scheduleNext(Math.min(BASE_INTERVAL + (stationaryCount * 2000), MAX_INTERVAL));
        stationaryCount++;
      }
    } catch (err) {
      handleError("Live Tracker", err);
      scheduleNext(MAX_INTERVAL);
    }
  };

  updatePosition();
}

// ==========================================
// DATA FETCHING
// ==========================================
let fetchStopsPromise = null; // Track in-flight request for deduplication

async function fetchStops() {
  // Deduplicate: if fetch already in progress, wait for it instead of starting new one
  if (fetchStopsPromise) {
    return fetchStopsPromise;
  }

  const loader = document.getElementById('loader');
  loader?.classList.remove('hidden');

  if (stopFetchController) stopFetchController.abort();
  stopFetchController = new AbortController();

  fetchStopsPromise = (async () => {
    try {
      const cachedTime = localStorage.getItem(CONFIG.CACHE.KEY_TIME);
      const cachedData = localStorage.getItem(CONFIG.CACHE.KEY_DATA);
      const now = Date.now();

      if ((cachedData && cachedTime && (now - parseInt(cachedTime, 10) < CONFIG.CACHE.DURATION_MS)) || !navigator.onLine) {
        if (cachedData) processStops(JSON.parse(cachedData));
      } else {
        const response = await fetchWithRetry(CONFIG.URLS.STOPS, { signal: stopFetchController.signal });
        const data = await response.json();
        localStorage.setItem(CONFIG.CACHE.KEY_DATA, JSON.stringify(data));
        localStorage.setItem(CONFIG.CACHE.KEY_TIME, now.toString());
        processStops(data);
      }
      updateStopsOnMap();
    } catch (err) {
      handleError("GTFS Fetch", err);
    } finally {
      loader?.classList.add('hidden');
      stopFetchController = null;
      fetchStopsPromise = null; // Clear so next call can proceed
    }
  })();

  return fetchStopsPromise;
}

function processStops(data) {
  allStops = Object.keys(data).map(key => ({ ...data[key], stop_id: key }));
}

// Pre-compute all marker icon variations at startup (called after Maps loads)
function initMarkerIcons() {
  const variations = [
    { key: 'n', selected: false, favorite: false, color: '#3b82f6', stroke: '#1e40af', scale: 8 },
    { key: 'f', selected: false, favorite: true, color: '#fbbf24', stroke: '#d97706', scale: 10 },
    { key: 'sn', selected: true, favorite: false, color: '#22c55e', stroke: '#16a34a', scale: 12 },
    { key: 'sf', selected: true, favorite: true, color: '#22c55e', stroke: '#16a34a', scale: 12 },
  ];

  variations.forEach(v => {
    markerIconCache.set(v.key, {
      path: google.maps.SymbolPath.CIRCLE,
      fillColor: v.color,
      fillOpacity: 1,
      strokeColor: v.stroke,
      strokeWeight: 2,
      scale: v.scale,
    });
  });
}

function getMarkerIcon(isSelected, isFavorite) {
  const key = `${isSelected ? 's' : ''}${isFavorite ? 'f' : 'n'}`;
  return markerIconCache.get(key);
}

function updateStopsOnMap(centerPoint = map.getCenter()) {
  if (!allStops.length) return;
  const lat = centerPoint.lat();
  const lng = centerPoint.lng();
  
  const nearby = allStops
    .map(stop => ({
      ...stop,
      distance: getDistanceFromLatLonInKm(lat, lng, stop.stop_lat, stop.stop_lon)
    }))
    .filter(stop => stop.distance <= CONFIG.MAP.MAX_DIST_KM)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, isConnectionSlow() ? 20 : CONFIG.MAP.MAX_MARKERS);

  nearby.forEach((stop, i) => {
    const isFav = favorites.includes(stop.stop_id);
    const isSelected = currentStop?.stop_id === stop.stop_id;
    let marker;

    if (i < markers.length) {
      marker = markers[i];
      const prevStopId = marker.stopData?.stop_id;
      const needsUpdate = prevStopId !== stop.stop_id;

      if (needsUpdate) {
        marker.setPosition({ lat: stop.stop_lat, lng: stop.stop_lon });
      }
      marker.setIcon(getMarkerIcon(isSelected, isFav));
      marker.setMap(map); // Ensure marker is visible (may have been hidden)

      // Only update click listener if stop changed
      if (needsUpdate) {
        marker.stopData = stop;
        google.maps.event.clearListeners(marker, 'click');
        marker.addListener('click', () => { haptic(20); openStopSheet(stop); });
      }
    } else {
      marker = new google.maps.Marker({
        position: { lat: stop.stop_lat, lng: stop.stop_lon },
        icon: getMarkerIcon(isSelected, isFav),
        map // Add marker to map
      });
      markers.push(marker);
      marker.stopData = stop;
      marker.addListener('click', () => { haptic(20); openStopSheet(stop); });
    }
  });
  
  for (let i = nearby.length; i < markers.length; i++) markers[i].setMap(null);
}

// ==========================================
// BOTTOM SHEET
// ==========================================
async function openStopSheet(stop) {
  const sheet = document.getElementById('stop-sheet');
  const content = document.getElementById('sheet-content');
  const title = document.getElementById('sheet-stop-name');
  const distanceEl = document.getElementById('stop-distance');
  
  // Reset any lingering transform from drag
  sheet.style.transition = 'transform 0.3s cubic-bezier(0.32, 0.72, 0, 1)';
  sheet.style.transform = '';
  
  currentStop = stop;
  
  const refPoint = userMarker ? 
    { lat: userMarker.getPosition().lat(), lng: userMarker.getPosition().lng() } : 
    { lat: map.getCenter().lat(), lng: map.getCenter().lng() };
  const distance = getDistanceFromLatLonInKm(refPoint.lat, refPoint.lng, stop.stop_lat, stop.stop_lon);
  
  // Update UI
  title.innerText = stop.stop_name;
  distanceEl.innerText = formatDistance(distance);
  updateFavBtnState(stop.stop_id);
  
  // Show sheet
  sheet.classList.remove('hidden');
  sheet.classList.add('visible');
  document.querySelector('.fab-container')?.classList.add('sheet-open');
  
  // Update map - center stop in visible area above the sheet
  updateStopsOnMap();
  map.panTo({ lat: stop.stop_lat, lng: stop.stop_lon });

  // Offset to center in visible area (sheet is 55vh, so offset by ~27.5% of screen)
  const sheetOffset = window.innerHeight * 0.275;
  map.panBy(0, sheetOffset);
  
  requestWakeLock();
  stopLiveTracking();
  content.innerHTML = getSkeletonHTML();
  
  if (liveDataController) liveDataController.abort();
  liveDataController = new AbortController();

  try {
    const res = await fetchWithRetry(`${CONFIG.URLS.LIVE_SM}${stop.stop_id}`, { signal: liveDataController.signal });
    const data = await res.json();
    currentDepartures = data.result || [];
    
    if (currentDepartures.length === 0) {
      content.innerHTML = `
        <div style="padding: 40px 20px; text-align: center; color: var(--text-muted);">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom: 12px; opacity: 0.5;">
            <circle cx="12" cy="12" r="10"/>
            <polyline points="12 6 12 12 16 14"/>
          </svg>
          <p>No upcoming departures</p>
        </div>`;
      return;
    }

    content.innerHTML = currentDepartures.map((visit, index) => {
      const line = escapeHtml(visit.lineref || '?');
      const dest = escapeHtml(visit.destinationdisplay || 'Unknown');
      const tripRef = visit.__tripref;
      const isLive = !!tripRef;

      let timeDiff = 0;
      const now = new Date();
      if (typeof visit.expectedarrivaltime === 'number') {
        timeDiff = Math.round((visit.expectedarrivaltime * 1000 - now.getTime()) / 60000);
      } else if (visit.expectedarrivaltime) {
        timeDiff = Math.round((new Date(visit.expectedarrivaltime) - now) / 60000);
      }

      const timeDisplay = timeDiff <= 0 ? 'Now' : `${timeDiff} min`;
      const timeClass = getTimeClass(timeDiff);
      const rowStyle = isLive ? '' : 'style="opacity: 0.6; cursor: default;"';

      return `
        <div class="arrival-item" data-index="${index}" ${rowStyle}>
          <div class="arrival-route">
            <span class="route-badge">${line}</span>
            <span class="route-destination">${dest}</span>
          </div>
          <div class="arrival-time-wrapper">
            ${isLive ? '<span class="live-indicator"><span class="live-dot"></span>Live</span>' : ''}
            <span class="arrival-time ${timeClass}">${timeDisplay}</span>
          </div>
        </div>`;
    }).join('');
  } catch (err) {
    handleError("Live Data", err);
    content.innerHTML = `
      <div style="padding: 40px 20px; text-align: center; color: var(--text-muted);">
        <p>Failed to load departures</p>
      </div>`;
  } finally {
    liveDataController = null; // Cleanup controller reference
  }
}

function closeSheet() {
  const sheet = document.getElementById('stop-sheet');
  sheet.style.transition = 'transform 0.3s cubic-bezier(0.32, 0.72, 0, 1)';
  sheet.classList.remove('visible');
  sheet.style.transform = 'translate3d(0, 100%, 0)';

  // Use transitionend for more reliable cleanup instead of setTimeout
  const onTransitionEnd = () => {
    sheet.style.transform = '';
    sheet.removeEventListener('transitionend', onTransitionEnd);
  };
  sheet.addEventListener('transitionend', onTransitionEnd);

  // Fallback timeout in case transitionend doesn't fire
  setTimeout(() => {
    sheet.removeEventListener('transitionend', onTransitionEnd);
    if (!sheet.classList.contains('visible')) {
      sheet.style.transform = '';
    }
  }, 350);

  document.querySelector('.fab-container')?.classList.remove('sheet-open');
  currentStop = null;
  releaseWakeLock();
  stopLiveTracking();
  updateStopsOnMap();
}

// ==========================================
// FAVORITES
// ==========================================
function toggleFavorite(id) {
  if (favorites.includes(id)) {
    favorites = favorites.filter(fid => fid !== id);
  } else {
    favorites.push(id);
  }
  localStorage.setItem('foliFavorites', JSON.stringify(favorites));
  updateFavBtnState(id);
  updateStopsOnMap();
}

function updateFavBtnState(id) {
  const btn = document.getElementById('fav-btn');
  btn?.classList.toggle('favorited', favorites.includes(id));
}

// ==========================================
// SEARCH OVERLAY
// ==========================================
const searchBtn = document.getElementById('search-btn');
const searchOverlay = document.getElementById('search-overlay');
const searchInput = document.getElementById('search-input');
const searchResults = document.getElementById('search-results');
const searchCloseBtn = document.getElementById('search-close-btn');

function openSearch() {
  haptic(15);
  searchOverlay.classList.remove('hidden');
  setTimeout(() => searchInput.focus(), 100);
}

function closeSearch() {
  searchOverlay.classList.add('hidden');
  searchInput.value = '';
  searchResults.innerHTML = '';
}

searchBtn?.addEventListener('click', openSearch);
searchCloseBtn?.addEventListener('click', closeSearch);

// Close search on escape key or tap outside
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !searchOverlay.classList.contains('hidden')) {
    closeSearch();
  }
});

searchOverlay?.addEventListener('click', (e) => {
  if (e.target === searchOverlay) {
    closeSearch();
  }
});

searchInput?.addEventListener('input', debounce((e) => {
  const query = e.target.value.toLowerCase().trim();
  
  if (query.length < 1) {
    searchResults.classList.remove('active');
    return;
  }
  
  // Search by stop name OR stop number/ID
  const filtered = allStops
    .filter(stop => {
      const nameMatch = stop.stop_name.toLowerCase().includes(query);
      const idMatch = stop.stop_id.toLowerCase().includes(query.replace(/[^0-9a-z]/gi, ''));
      // Also match "stop 65" or "stop65" patterns
      const stopNumMatch = query.replace(/stop\s*/i, '').trim();
      const numMatch = stopNumMatch && stop.stop_id.toLowerCase().includes(stopNumMatch);
      return nameMatch || idMatch || numMatch;
    })
    .slice(0, 15)
    .reverse(); // Reverse so most relevant is at bottom (closest to thumb)
  
  if (filtered.length > 0) {
    searchResults.innerHTML = filtered.map(stop => `
      <div class="search-result-item" data-stop-id="${escapeHtml(stop.stop_id)}">
        <div class="search-result-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/>
            <circle cx="12" cy="10" r="3"/>
          </svg>
        </div>
        <div class="search-result-text">
          <h4>${escapeHtml(stop.stop_name)}</h4>
          <p>Stop #${escapeHtml(stop.stop_id)}</p>
        </div>
      </div>
    `).join('');
    searchResults.classList.add('active');
  } else {
    searchResults.innerHTML = '<div style="padding: 16px; text-align: center; color: var(--text-muted);">No stops found</div>';
    searchResults.classList.add('active');
  }
}, 150));

searchResults?.addEventListener('click', (e) => {
  const item = e.target.closest('.search-result-item');
  if (!item) return;
  
  const stop = allStops.find(s => s.stop_id === item.dataset.stopId);
  if (stop) {
    haptic(15);
    closeSearch();
    map.panTo({ lat: stop.stop_lat, lng: stop.stop_lon });
    openStopSheet(stop);
  }
});

// ==========================================
// EVENT LISTENERS
// ==========================================
document.getElementById('sheet-content')?.addEventListener('click', (e) => {
  const row = e.target.closest('.arrival-item');
  if (row?.dataset.index) {
    const visit = currentDepartures[parseInt(row.dataset.index)];
    const tripRef = visit.__tripref;
    if (tripRef) {
      haptic(20);
      startLiveTracking(tripRef);
      if (visit.encodedPolyline) drawRouteLine(visit.encodedPolyline);
      if (window.innerWidth < 600) closeSheet();
    }
  }
});

document.getElementById('close-sheet')?.addEventListener('click', closeSheet);

document.getElementById('fav-btn')?.addEventListener('click', () => {
  if (currentStop) {
    haptic(15);
    toggleFavorite(currentStop.stop_id);
  }
});

document.getElementById('go-btn')?.addEventListener('click', () => {
  if (currentStop) {
    haptic(10);
    window.open(
      `https://www.google.com/maps/dir/?api=1&destination=${currentStop.stop_lat},${currentStop.stop_lon}&travelmode=walking`,
      '_blank'
    );
  }
});

// Location button - simple toggle
document.getElementById('location-btn')?.addEventListener('click', () => {
  haptic(15);
  toggleGeolocation();
});

// Refresh button - simple with spin
document.getElementById('refresh-btn')?.addEventListener('click', () => { 
  haptic(10);
  const btn = document.getElementById('refresh-btn');
  btn.classList.add('spinning');
  if (currentStop) openStopSheet(currentStop);
  setTimeout(() => btn.classList.remove('spinning'), 1000);
});

// Drag to close bottom sheet
const stopSheet = document.getElementById('stop-sheet');
let isDragging = false;
let startY = 0;
let currentY = 0;

stopSheet?.addEventListener('touchstart', (e) => {
  // Don't interfere with button taps
  if (e.target.closest('button')) return;

  // Only allow drag from the header area (top 100px of sheet)
  const touch = e.touches[0];
  const rect = stopSheet.getBoundingClientRect();
  const touchY = touch.clientY - rect.top;

  if (touchY > 100) return; // Only drag from top area (handle + header)

  isDragging = true;
  startY = touch.clientY;
  currentY = startY;
  stopSheet.style.transition = 'none';
}, { passive: true });

document.addEventListener('touchmove', (e) => {
  if (!isDragging) return;
  
  currentY = e.touches[0].clientY;
  const deltaY = currentY - startY;
  
  // Only allow dragging down (positive deltaY)
  if (deltaY > 0) {
    stopSheet.style.transform = `translate3d(0, ${deltaY}px, 0)`;
  }
}, { passive: true });

document.addEventListener('touchend', () => {
  if (!isDragging) return;
  isDragging = false;

  stopSheet.style.transition = 'transform 0.3s cubic-bezier(0.32, 0.72, 0, 1)';
  const deltaY = currentY - startY;

  // If dragged more than 80px down, close the sheet
  if (deltaY > 80) {
    closeSheet();
  } else {
    // Snap back to open position
    stopSheet.style.transform = 'translate3d(0, 0, 0)';
  }
});

// ==========================================
// GEOLOCATION
// ==========================================
// Debounced version to prevent excessive map updates from geolocation
let lastGeoUpdate = 0;
const GEO_UPDATE_THROTTLE = 2000; // Only update stops every 2 seconds max

function toggleGeolocation() {
  const btn = document.getElementById('location-btn');

  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
    btn?.classList.remove('active');
    if (userMarker) userMarker.setMap(null);
    userMarker = null;
    return;
  }

  btn?.classList.add('active');
  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const latLng = new google.maps.LatLng(pos.coords.latitude, pos.coords.longitude);
      currentPos = { lat: pos.coords.latitude, lng: pos.coords.longitude };

      if (!userMarker) {
        userMarker = new google.maps.Marker({
          position: latLng, map, title: "You",
          icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: 10, fillColor: "#3b82f6", fillOpacity: 1,
            strokeColor: "white", strokeWeight: 3
          },
          zIndex: 999
        });
        map.setCenter(latLng);
        map.setZoom(16);
        updateStopsOnMap();
      } else {
        userMarker.setPosition(latLng);
        // Throttle stop updates to prevent jank during continuous position updates
        const now = Date.now();
        if (now - lastGeoUpdate > GEO_UPDATE_THROTTLE) {
          lastGeoUpdate = now;
          updateStopsOnMap();
        }
      }
    },
    (err) => {
      console.warn(err);
      btn?.classList.remove('active');
    },
    CONFIG.GEO.OPTIONS
  );
}

// Pause GPS tracking when app is backgrounded to save battery
let wasTrackingBeforeHidden = false;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    // App going to background - pause GPS
    if (watchId !== null) {
      wasTrackingBeforeHidden = true;
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    // Also stop live tracking to save battery
    stopLiveTracking();
  } else {
    // App coming back - resume GPS if it was active
    if (wasTrackingBeforeHidden) {
      wasTrackingBeforeHidden = false;
      toggleGeolocation();
    }
  }
});

// ==========================================
// PWA
// ==========================================
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  setTimeout(() => {
    const banner = document.getElementById('install-banner');
    if (banner && !localStorage.getItem('pwaDismissed')) banner.classList.remove('hidden');
  }, 30000);
});

document.getElementById('install-btn')?.addEventListener('click', async () => {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    deferredPrompt = null;
    document.getElementById('install-banner')?.classList.add('hidden');
  }
});

document.getElementById('close-install')?.addEventListener('click', () => {
  document.getElementById('install-banner')?.classList.add('hidden');
  localStorage.setItem('pwaDismissed', 'true');
});

// ==========================================
// INIT
// ==========================================
function updateAppHeight() {
  document.documentElement.style.setProperty('--app-height', `${window.innerHeight}px`);
}
window.addEventListener('resize', debounce(updateAppHeight, 100));
updateAppHeight();

const style = document.createElement('style');
style.textContent = '@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }';
document.head.appendChild(style);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js'));
}

loadMapsScript();