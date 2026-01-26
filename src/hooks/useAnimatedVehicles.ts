import { useRef, useEffect, useMemo, useState } from 'react';

export interface VehiclePosition {
  id: string;
  latitude: number;
  longitude: number;
  [key: string]: unknown; // Allow other fields to pass through
}

export interface AnimatedPosition extends VehiclePosition {
  bearing: number | null;
}

interface AnimationState {
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
  startTime: number;
  bearing: number | null;
}

// Cubic ease-out: fast start, smooth deceleration
function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

// Calculate distance in meters between two coordinates (Haversine)
function getDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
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
function calculateBearing(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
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

// Check if user prefers reduced motion
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useAnimatedVehicles(
  vehicles: VehiclePosition[],
  animationDuration: number
): AnimatedPosition[] {
  // Animation state for each vehicle (persists between renders)
  const animationStateRef = useRef<Map<string, AnimationState>>(new Map());

  // Current interpolated positions (triggers re-renders)
  const [interpolatedPositions, setInterpolatedPositions] = useState<
    Map<string, { lat: number; lng: number; bearing: number | null }>
  >(new Map());

  // Animation frame ID for cleanup
  const frameIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);

  // Reduced motion preference (checked once on mount)
  const reducedMotionRef = useRef<boolean>(false);
  useEffect(() => {
    reducedMotionRef.current = prefersReducedMotion();

    // Listen for changes to motion preference
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handler = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
    };
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, []);

  // Update animation state when vehicles change
  useEffect(() => {
    const now = performance.now();
    const currentState = animationStateRef.current;
    const currentVehicleIds = new Set(vehicles.map((v) => v.id));

    // Remove vehicles that no longer exist
    for (const id of currentState.keys()) {
      if (!currentVehicleIds.has(id)) {
        currentState.delete(id);
      }
    }

    // Update or add vehicles
    for (const vehicle of vehicles) {
      const existing = currentState.get(vehicle.id);

      if (existing) {
        // Vehicle exists: current interpolated position becomes "from", new becomes "to"
        const currentInterpolated = interpolatedPositions.get(vehicle.id);
        const fromLat = currentInterpolated?.lat ?? existing.toLat;
        const fromLng = currentInterpolated?.lng ?? existing.toLng;

        // Calculate distance to determine if we should update bearing
        const distance = getDistanceMeters(
          fromLat,
          fromLng,
          vehicle.latitude,
          vehicle.longitude
        );

        // Only update bearing if moved more than ~5 meters
        const bearing =
          distance > 5
            ? calculateBearing(fromLat, fromLng, vehicle.latitude, vehicle.longitude)
            : existing.bearing;

        currentState.set(vehicle.id, {
          fromLat,
          fromLng,
          toLat: vehicle.latitude,
          toLng: vehicle.longitude,
          startTime: now,
          bearing,
        });
      } else {
        // New vehicle: set both from and to to initial position
        currentState.set(vehicle.id, {
          fromLat: vehicle.latitude,
          fromLng: vehicle.longitude,
          toLat: vehicle.latitude,
          toLng: vehicle.longitude,
          startTime: now,
          bearing: null,
        });
      }
    }
  }, [vehicles]); // eslint-disable-line react-hooks/exhaustive-deps

  // Animation loop
  useEffect(() => {
    // Target FPS: 30 normal, 10 for reduced motion
    const targetFps = reducedMotionRef.current ? 10 : 30;
    const frameInterval = 1000 / targetFps;

    function animate(timestamp: number) {
      // Frame rate limiting
      const elapsed = timestamp - lastFrameTimeRef.current;
      if (elapsed < frameInterval) {
        frameIdRef.current = requestAnimationFrame(animate);
        return;
      }
      lastFrameTimeRef.current = timestamp - (elapsed % frameInterval);

      const currentState = animationStateRef.current;
      if (currentState.size === 0) {
        frameIdRef.current = requestAnimationFrame(animate);
        return;
      }

      const newPositions = new Map<
        string,
        { lat: number; lng: number; bearing: number | null }
      >();
      let hasChanges = false;

      for (const [id, state] of currentState) {
        // Calculate progress (0 to 1)
        const animElapsed = timestamp - state.startTime;
        const rawProgress = Math.min(animElapsed / animationDuration, 1);

        // Apply easing (skip easing for reduced motion - instant jump)
        const progress = reducedMotionRef.current ? 1 : easeOutCubic(rawProgress);

        // Interpolate position
        const lat = state.fromLat + (state.toLat - state.fromLat) * progress;
        const lng = state.fromLng + (state.toLng - state.fromLng) * progress;

        newPositions.set(id, { lat, lng, bearing: state.bearing });

        // Check if position actually changed (avoid unnecessary re-renders)
        const prev = interpolatedPositions.get(id);
        if (
          !prev ||
          Math.abs(prev.lat - lat) > 0.000001 ||
          Math.abs(prev.lng - lng) > 0.000001 ||
          prev.bearing !== state.bearing
        ) {
          hasChanges = true;
        }
      }

      // Only update state if something changed
      if (hasChanges) {
        setInterpolatedPositions(newPositions);
      }

      frameIdRef.current = requestAnimationFrame(animate);
    }

    frameIdRef.current = requestAnimationFrame(animate);

    return () => {
      if (frameIdRef.current !== null) {
        cancelAnimationFrame(frameIdRef.current);
      }
    };
  }, [animationDuration]); // eslint-disable-line react-hooks/exhaustive-deps

  // Memoize output: combine original vehicle data with interpolated positions
  const animatedVehicles = useMemo(() => {
    return vehicles.map((vehicle): AnimatedPosition => {
      const interpolated = interpolatedPositions.get(vehicle.id);

      if (interpolated) {
        return {
          ...vehicle,
          latitude: interpolated.lat,
          longitude: interpolated.lng,
          bearing: interpolated.bearing,
        };
      }

      // Fallback: no interpolation yet, use original position
      return {
        ...vehicle,
        bearing: null,
      };
    });
  }, [vehicles, interpolatedPositions]);

  return animatedVehicles;
}

export default useAnimatedVehicles;
