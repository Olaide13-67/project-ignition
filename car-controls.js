/**
 * PROJECT IGNITION — Digital Key & Vehicle Interaction Controller
 * Coordinates vehicle state (Lock/Unlock, Headlights, Hazards, Doors, Bonnet, Boot,
 * Engine Start/Stop, Hold-to-Rev) between the 3D Showroom Viewer, GSAP animations, and AudioManager.
 * Enforces realistic interlocks and honest GLB mesh capability reporting.
 */

import gsap from 'gsap';
import { getManifestForVehicle } from './car-data.js';

export class CarControlSystem {
  constructor({ viewer, audioManager, onStateChange, onFeedback }) {
    this.viewer = viewer;
    this.audio = audioManager;
    this.onStateChange = onStateChange || (() => {});
    this.onFeedback = onFeedback || (() => {});

    this.vehicle = null;
    this.manifest = null;
    this.asset = null;
    this.sessionToken = 0;

    this.state = {
      locked: true,
      headlights: false,
      hazards: false,
      indicatorBlinkOn: false,
      doorsOpen: false,
      bonnetOpen: false,
      bootOpen: false,
      engineState: 'off', // 'off' | 'starting' | 'running' | 'stopping'
      isRevving: false,
      usingRealAudioSamples: false,
      rpm: 0,
      isLockingSequence: false,
    };

    this.hazardIntervalId = null;
    this.flashTimeouts = [];
    this.activeTweens = [];
  }

  resetForVehicle(vehicle, assetResult) {
    this.sessionToken += 1;
    this._clearTimersAndTweens();
    this.audio.stopEngineImmediate();

    this.vehicle = vehicle;
    this.manifest = getManifestForVehicle(vehicle.id);
    this.asset = assetResult;

    // Preload real CC-BY-3.0 MP3 engine recordings for this car without blocking UI
    if (this.manifest?.audio) {
      this.audio.preloadVehicleAudio(this.manifest.audio);
    }

    this.state = {
      locked: true,
      headlights: false,
      hazards: false,
      indicatorBlinkOn: false,
      doorsOpen: false,
      bonnetOpen: false,
      bootOpen: false,
      engineState: 'off',
      isRevving: false,
      usingRealAudioSamples: this.audio.hasRealSampleFor(this.manifest?.audio),
      rpm: 0,
      isLockingSequence: false,
    };

    this.viewer.setHeadlights(false);
    this.viewer.setIndicators(false);
    this.viewer.setDashboardLit(false);
    this.viewer.setEngineVibration(0);

    this._emitState();
  }

  _clearTimersAndTweens() {
    if (this.hazardIntervalId) {
      clearInterval(this.hazardIntervalId);
      this.hazardIntervalId = null;
    }
    this.flashTimeouts.forEach((id) => clearTimeout(id));
    this.flashTimeouts = [];
    this.activeTweens.forEach((tw) => tw.kill());
    this.activeTweens = [];
  }

  _emitState() {
    this.onStateChange({ ...this.state }, this.asset?.capabilities || {});
  }

  _triggerIndicatorPulse(count = 2) {
    if (this.state.hazards) return;

    this.flashTimeouts.forEach((id) => clearTimeout(id));
    this.flashTimeouts = [];

    for (let i = 0; i < count; i++) {
      const onDelay = i * 280;
      const offDelay = onDelay + 140;

      this.flashTimeouts.push(
        setTimeout(() => {
          this.state.indicatorBlinkOn = true;
          this.viewer.setIndicators(true);
          this._emitState();
        }, onDelay)
      );

      this.flashTimeouts.push(
        setTimeout(() => {
          this.state.indicatorBlinkOn = false;
          this.viewer.setIndicators(false);
          this._emitState();
        }, offDelay)
      );
    }
  }

  unlock() {
    if (!this.vehicle || this.state.isLockingSequence) return;
    this.audio.unlockFromGesture();
    this.audio.playUnlock();
    this.state.locked = false;
    this._triggerIndicatorPulse(2);
    this._emitState();
    this.onFeedback(`${this.vehicle.name} unlocked.`, 'info');
  }

  async lock() {
    if (!this.vehicle || this.state.isLockingSequence) return;
    this.audio.unlockFromGesture();
    const token = this.sessionToken;

    const hasOpenPanels = this.state.doorsOpen || this.state.bonnetOpen || this.state.bootOpen;
    if (hasOpenPanels) {
      this.state.isLockingSequence = true;
      this._emitState();
      this.onFeedback('Closing open panels before locking...', 'info');

      const closingTasks = [];
      if (this.state.doorsOpen) closingTasks.push(this.setDoorsOpen(false));
      if (this.state.bonnetOpen) closingTasks.push(this.setBonnetOpen(false));
      if (this.state.bootOpen) closingTasks.push(this.setBootOpen(false));
      await Promise.all(closingTasks);
      if (token !== this.sessionToken) return;
      this.state.isLockingSequence = false;
    }

    if (this.state.doorsOpen || this.state.bonnetOpen || this.state.bootOpen) {
      this.onFeedback('Cannot lock while panels remain open.', 'warning');
      return;
    }

    this.audio.playLock();
    this.state.locked = true;
    this._triggerIndicatorPulse(1);
    this._emitState();
    this.onFeedback(`${this.vehicle.name} secured & locked.`, 'info');
  }

  toggleHeadlights() {
    if (!this.vehicle) return;
    this.audio.unlockFromGesture();
    const next = !this.state.headlights;
    this.audio.playHeadlightClick(next);

    if (!this.viewer.hasCapability('headlights') && !this.viewer.hasCapability('taillights')) {
      this.onFeedback(
        `Headlights unavailable — awaiting ${this.vehicle.name} GLB with separate headlight/taillight meshes.`,
        'warning'
      );
      return;
    }

    this.state.headlights = next;
    this.viewer.setHeadlights(next);
    this._emitState();
    this.onFeedback(next ? 'Headlights & taillights illuminated.' : 'Exterior lighting switched off.', 'info');
  }

  toggleHazards() {
    if (!this.vehicle) return;
    this.audio.unlockFromGesture();
    const next = !this.state.hazards;
    this.state.hazards = next;

    if (this.hazardIntervalId) {
      clearInterval(this.hazardIntervalId);
      this.hazardIntervalId = null;
    }

    if (next) {
      let high = true;
      const step = () => {
        this.state.indicatorBlinkOn = high;
        this.viewer.setIndicators(high);
        this.audio.playIndicatorTick(high);
        this._emitState();
        high = !high;
      };
      step();
      this.hazardIntervalId = setInterval(step, 480);

      if (!this.viewer.hasCapability('indicators')) {
        this.onFeedback('Hazard flasher & relay audio active (3D indicator meshes unavailable on this model).', 'warning');
      } else {
        this.onFeedback('Hazard warning indicators active.', 'info');
      }
    } else {
      this.state.indicatorBlinkOn = false;
      this.viewer.setIndicators(false);
      this._emitState();
      this.onFeedback('Hazard warning indicators deactivated.', 'info');
    }
  }

  async toggleDoors() {
    if (!this.vehicle) return;
    this.audio.unlockFromGesture();
    if (this.state.locked) {
      this.onFeedback('Vehicle is locked. Press Unlock before opening doors.', 'warning');
      return;
    }
    return this.setDoorsOpen(!this.state.doorsOpen);
  }

  setDoorsOpen(open) {
    if (!this.viewer.hasCapability('doors')) {
      this.onFeedback(
        `Doors unavailable — ${this.vehicle.name} GLB has no separate openable door meshes.`,
        'warning'
      );
      return Promise.resolve(false);
    }

    const pivotL = this.viewer.getPivot('doorLeft');
    const pivotR = this.viewer.getPivot('doorRight');
    const hinges = this.manifest?.hinges || { doorType: 'conventional', doorOpenAngleDeg: 62 };
    const angleRad = (hinges.doorOpenAngleDeg * Math.PI) / 180;

    this.audio.playLatchSound(open);
    this.state.doorsOpen = open;
    this._emitState();

    const animations = [];
    const buildDoorTargetRot = (pivot) => {
      const base = pivot.userData.baseRot;
      if (!open) return { x: base.x, y: base.y, z: base.z };
      const sign = pivot.userData.openSign ?? 1;
      const liftSign = pivot.userData.liftSign ?? -1;

      if (hinges.doorType === 'scissor') {
        return {
          x: base.x + liftSign * angleRad,
          y: base.y + sign * 0.22,
          z: base.z,
        };
      }
      if (hinges.doorType === 'dihedral') {
        return {
          x: base.x + liftSign * 0.34,
          y: base.y + sign * angleRad,
          z: base.z,
        };
      }
      return { x: base.x, y: base.y + sign * angleRad, z: base.z };
    };

    if (pivotL) {
      animations.push(this._animatePivot(pivotL, buildDoorTargetRot(pivotL), 0.75));
    }
    if (pivotR) {
      animations.push(this._animatePivot(pivotR, buildDoorTargetRot(pivotR), 0.75));
    }

    this.onFeedback(
      open ? `${this.vehicle.doorMechanismLabel} opened (${hinges.doorOpenAngleDeg}°).` : 'Doors closed.',
      'info'
    );
    return Promise.all(animations).then(() => true);
  }

  async toggleBonnet() {
    if (!this.vehicle) return;
    this.audio.unlockFromGesture();
    return this.setBonnetOpen(!this.state.bonnetOpen);
  }

  setBonnetOpen(open) {
    if (!this.viewer.hasCapability('hood')) {
      this.onFeedback(
        `Bonnet unavailable — ${this.vehicle.name} GLB has no separate openable hood/bonnet mesh.`,
        'warning'
      );
      return Promise.resolve(false);
    }

    const pivot = this.viewer.getPivot('hood');
    const hinges = this.manifest?.hinges || { hoodHinge: 'rear-cowl', hoodOpenAngleDeg: 46 };
    const angleRad = (hinges.hoodOpenAngleDeg * Math.PI) / 180;
    const base = pivot.userData.baseRot;
    const sign = pivot.userData.openSign ?? 1;

    this.audio.playLatchSound(open);
    this.state.bonnetOpen = open;
    this._emitState();

    const targetRot = open
      ? { x: base.x + sign * angleRad, y: base.y, z: base.z }
      : { x: base.x, y: base.y, z: base.z };

    this.onFeedback(open ? `Bonnet opened (${this.vehicle.bonnetBayLabel}).` : 'Bonnet closed.', 'info');
    return this._animatePivot(pivot, targetRot, 0.72).then(() => true);
  }

  async toggleBoot() {
    if (!this.vehicle) return;
    this.audio.unlockFromGesture();
    return this.setBootOpen(!this.state.bootOpen);
  }

  setBootOpen(open) {
    const bootLabel = this.asset?.capabilities?.bootLabel || this.manifest?.hinges?.bootLabel || 'Boot';
    if (!this.viewer.hasCapability('boot')) {
      this.onFeedback(
        `${bootLabel} unavailable — ${this.vehicle.name} GLB has no separate openable rear deck/wing mesh.`,
        'warning'
      );
      return Promise.resolve(false);
    }

    const pivot = this.viewer.getPivot('boot');
    const hinges = this.manifest?.hinges || { bootHinge: 'upper-deck', bootOpenAngleDeg: 55 };
    const angleRad = (hinges.bootOpenAngleDeg * Math.PI) / 180;
    const base = pivot.userData.baseRot;
    const sign = pivot.userData.openSign ?? -1;

    this.audio.playLatchSound(open);
    this.state.bootOpen = open;
    this._emitState();

    const targetRot = open
      ? { x: base.x + sign * angleRad, y: base.y, z: base.z }
      : { x: base.x, y: base.y, z: base.z };

    this.onFeedback(open ? `${bootLabel} opened (${this.vehicle.bootBayLabel}).` : `${bootLabel} closed.`, 'info');
    return this._animatePivot(pivot, targetRot, 0.72).then(() => true);
  }

  async toggleEngine() {
    if (!this.vehicle) return;
    if (this.state.engineState === 'starting' || this.state.engineState === 'stopping') return;

    this.audio.unlockFromGesture();
    const token = this.sessionToken;

    if (this.state.engineState === 'off') {
      this.state.engineState = 'starting';
      this.state.isRevving = false;
      this.viewer.setDashboardLit(true);
      this._emitState();
      this.onFeedback(`Cranking ${this.vehicle.specs.configuration}...`, 'info');

      const result = await this.audio.startEngineSequence(this.manifest?.audio, (rpm) => {
        if (token !== this.sessionToken) return;
        this.state.rpm = rpm;
        this._emitState();
      });

      if (token !== this.sessionToken) return;

      if (result?.started && this.state.engineState === 'starting') {
        this.state.engineState = 'running';
        this.state.usingRealAudioSamples = Boolean(result.usingRealSamples);
        this.viewer.setEngineVibration(1.0);
        this._emitState();
        const modeText = result.usingRealAudioSamples
          ? 'CC-BY-3.0 recording + harmonic synthesis'
          : 'Web Audio vehicle synthesis';
        this.onFeedback(`${this.vehicle.name} idling (${modeText}). Hold REV ENGINE to accelerate.`, 'info');
      } else {
        this.state.engineState = 'off';
        this.state.rpm = 0;
        this.viewer.setDashboardLit(false);
        this._emitState();
        this.onFeedback('Audio output unavailable or blocked by browser.', 'warning');
      }
    } else if (this.state.engineState === 'running') {
      this.state.engineState = 'stopping';
      this.state.isRevving = false;
      this.viewer.setEngineVibration(0);
      this.viewer.setDashboardLit(false);
      this.audio.stopEngineSequence();
      this._emitState();

      setTimeout(() => {
        if (token !== this.sessionToken) return;
        if (this.state.engineState === 'stopping') {
          this.state.engineState = 'off';
          this.state.isRevving = false;
          this.state.rpm = 0;
          this._emitState();
          this.onFeedback('Engine shut down.', 'info');
        }
      }, 420);
    }
  }

  /**
   * Hold-to-Rev start (mouse/touch/keyboard down)
   */
  beginRev() {
    if (!this.vehicle) return false;
    this.audio.unlockFromGesture();
    if (this.state.engineState !== 'running') {
      this.onFeedback('Start the engine before holding REV.', 'warning');
      return false;
    }
    if (this.state.isRevving) return true;

    const ok = this.audio.startRev();
    if (!ok) return false;

    this.state.isRevving = true;
    this.viewer.setEngineVibration(2.6);
    this._emitState();
    this.onFeedback(`Revving ${this.vehicle.specs.configuration} — release to return to idle.`, 'info');
    return true;
  }

  /**
   * Hold-to-Rev release (mouse/touch/pointer cancel/blur)
   */
  endRev(immediate = false) {
    if (!this.state.isRevving && !this.audio.isHoldingRev) return;
    this.audio.stopRev(immediate);
    this.state.isRevving = false;
    if (this.state.engineState === 'running') {
      this.viewer.setEngineVibration(1.0);
      this.onFeedback(`${this.vehicle.name} decelerating back to idle.`, 'info');
    } else {
      this.viewer.setEngineVibration(0);
    }
    this._emitState();
  }

  _animatePivot(pivot, targetRot, duration) {
    return new Promise((resolve) => {
      const tw = gsap.to(pivot.rotation, {
        x: targetRot.x,
        y: targetRot.y,
        z: targetRot.z,
        duration,
        ease: 'power3.inOut',
        onComplete: () => {
          this.activeTweens = this.activeTweens.filter((t) => t !== tw);
          resolve();
        },
      });
      this.activeTweens.push(tw);
    });
  }
}
