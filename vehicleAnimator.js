/**
 * Vehicle Animation Module
 * Provides smooth interpolation between polled vehicle positions
 */

// Cubic ease-out: fast start, smooth deceleration
function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

// Calculate distance in meters between two coordinates (Haversine)
function getDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000; // Earth radius in meters
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// Calculate bearing in degrees (0-360) from point A to point B
function calculateBearing(lat1, lng1, lat2, lng2) {
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const lat1Rad = (lat1 * Math.PI) / 180;
  const lat2Rad = (lat2 * Math.PI) / 180;

  const y = Math.sin(dLng) * Math.cos(lat2Rad);
  const x =
    Math.cos(lat1Rad) * Math.sin(lat2Rad) -
    Math.sin(lat1Rad) * Math.cos(lat2Rad) * Math.cos(dLng);

  const bearing = (Math.atan2(y, x) * 180) / Math.PI;
  return (bearing + 360) % 360;
}

/**
 * Creates a vehicle animator instance
 * @param {Object} options
 * @param {number} options.duration - Animation duration in ms (should match poll interval)
 * @param {function} options.onUpdate - Callback with interpolated position: ({ lat, lng, bearing }) => void
 */
export function createVehicleAnimator(options = {}) {
  const duration = options.duration || 5000;
  const onUpdate = options.onUpdate || (() => {});

  // Animation state
  let fromLat = null;
  let fromLng = null;
  let toLat = null;
  let toLng = null;
  let startTime = null;
  let bearing = null;
  let frameId = null;
  let lastFrameTime = 0;
  let isRunning = false;

  // Check reduced motion preference
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Target FPS: 30 normal, 10 for reduced motion
  const targetFps = prefersReducedMotion ? 10 : 30;
  const frameInterval = 1000 / targetFps;

  function animate(timestamp) {
    if (!isRunning) return;

    // Frame rate limiting
    const elapsed = timestamp - lastFrameTime;
    if (elapsed < frameInterval) {
      frameId = requestAnimationFrame(animate);
      return;
    }
    lastFrameTime = timestamp - (elapsed % frameInterval);

    // Skip if no position set
    if (fromLat === null || toLat === null) {
      frameId = requestAnimationFrame(animate);
      return;
    }

    // Calculate progress (0 to 1)
    const animElapsed = timestamp - startTime;
    const rawProgress = Math.min(animElapsed / duration, 1);

    // Apply easing (instant for reduced motion)
    const progress = prefersReducedMotion ? 1 : easeOutCubic(rawProgress);

    // Interpolate position
    const lat = fromLat + (toLat - fromLat) * progress;
    const lng = fromLng + (toLng - fromLng) * progress;

    // Call update callback
    onUpdate({ lat, lng, bearing });

    frameId = requestAnimationFrame(animate);
  }

  return {
    /**
     * Update the target position (call this when new poll data arrives)
     * @param {number} lat - New latitude
     * @param {number} lng - New longitude
     * @param {number} [apiBearing] - Optional bearing from API (used as fallback)
     */
    updatePosition(lat, lng, apiBearing = null) {
      const now = performance.now();

      if (fromLat === null) {
        // First position: no animation, just set
        fromLat = lat;
        fromLng = lng;
        toLat = lat;
        toLng = lng;
        bearing = apiBearing;
      } else {
        // Calculate current interpolated position for smooth transition
        const animElapsed = now - startTime;
        const rawProgress = Math.min(animElapsed / duration, 1);
        const progress = prefersReducedMotion ? 1 : easeOutCubic(rawProgress);

        // Current interpolated position becomes new "from"
        fromLat = fromLat + (toLat - fromLat) * progress;
        fromLng = fromLng + (toLng - fromLng) * progress;

        // New position becomes "to"
        toLat = lat;
        toLng = lng;

        // Calculate bearing from movement (only if moved > 5 meters)
        const distance = getDistanceMeters(fromLat, fromLng, lat, lng);
        if (distance > 5) {
          bearing = calculateBearing(fromLat, fromLng, lat, lng);
        } else if (apiBearing !== null) {
          // Use API bearing if not moving much
          bearing = apiBearing;
        }
        // Otherwise keep existing bearing
      }

      startTime = now;
    },

    /**
     * Start the animation loop
     */
    start() {
      if (isRunning) return;
      isRunning = true;
      lastFrameTime = performance.now();
      frameId = requestAnimationFrame(animate);
    },

    /**
     * Stop the animation loop
     */
    stop() {
      isRunning = false;
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
    },

    /**
     * Reset all state
     */
    reset() {
      this.stop();
      fromLat = null;
      fromLng = null;
      toLat = null;
      toLng = null;
      startTime = null;
      bearing = null;
    },

    /**
     * Get current interpolated position (without callback)
     * @returns {{ lat: number, lng: number, bearing: number | null } | null}
     */
    getCurrentPosition() {
      if (fromLat === null || toLat === null) return null;

      const now = performance.now();
      const animElapsed = now - startTime;
      const rawProgress = Math.min(animElapsed / duration, 1);
      const progress = prefersReducedMotion ? 1 : easeOutCubic(rawProgress);

      return {
        lat: fromLat + (toLat - fromLat) * progress,
        lng: fromLng + (toLng - fromLng) * progress,
        bearing
      };
    }
  };
}

export default createVehicleAnimator;
