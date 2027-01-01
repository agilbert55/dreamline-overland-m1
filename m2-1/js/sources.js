// Truck and replay sources share one reading interface.
// Readings match GeolocationPosition: timestamp + coords.

export class TruckSource {
  constructor(engine, { onUpdate, onError, canReceive } = {}) {
    this.engine = engine;
    this.onUpdate = onUpdate;
    this.onError = onError;
    this.canReceive = canReceive;
    this.watch = null;
  }

  start() {
    if (!navigator.geolocation) {
      this.onError?.("Location unavailable");
      return;
    }
    this.stop();
    this.engine.setClock(() => ({ wall: Date.now(), mono: performance.now() }));
    this.engine.beginAcquisition();
    this.watch = navigator.geolocation.watchPosition(
      (pos) => {
        if (this.canReceive && !this.canReceive()) return;
        const snap = this.engine.receive(pos, Date.now(), performance.now());
        this.onUpdate?.(snap, { simulated: false, reading: pos });
      },
      (err) => {
        if (this.canReceive && !this.canReceive()) return;
        this.onError?.(err?.message || "Location error");
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
  }

  stop() {
    if (this.watch !== null) {
      try { navigator.geolocation.clearWatch(this.watch); } catch {}
    }
    this.watch = null;
  }
}
