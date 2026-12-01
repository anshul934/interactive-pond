const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const lerp = (from, to, amount) => from + (to - from) * amount;
const easeInOut = (value) => value * value * (3 - 2 * value);
// ---- Frog water-sway tuning ----
const FROG_PUSH = 500;       // how hard ripples/waves shove the frog (px/s²)
const FROG_SPRING = 7;       // pull back to its swim line
const FROG_DAMPING = 2.6;    // lower = bouncier
const FROG_MAX_DRIFT = 12;   // max px a wave can displace the frog
const FROG_ROCK_SCALE = 1.15;     // covers the rock's lumpy outline (rock.r is the base radius)
const FROG_ROCK_MARGIN = 10;      // extra clearance around the rock (px)
const FROG_ROCK_LOOKAHEAD = 70;   // how far ahead it starts steering around a rock (px)

export class FrogNpc {
  constructor() {
    this.state = "waiting";
    this.waitTimer = 2 + Math.random() * 8;
    this.x = 0;
    this.y = 0;
    this.angle = 0;
    this.hopTime = 0;
    this.hopDuration = 0.55;
    this.hopStart = null;
    this.hopEnd = null;
    this.exitSide = 1;
    this.targetPad = null;
    this.color = ["#a7d948", "#c2e36b", "#82c955"][Math.floor(Math.random() * 3)];
    this.bobPhase = Math.random() * Math.PI * 2;
    this.swimPhase = Math.random() * Math.PI * 2;
    this.waterRippleEvents = [];
    this.splashEvents = []; // droplet splashes, consumed by the simulation
    this.swayX = 0;  // wave-driven visual offset (px)
    this.swayY = 0;
    this.swayVx = 0;
    this.swayVy = 0;
  }

  update(dt, width, height, lilyPads, enabled, depthAt = () => 1, rocks = []) {
    this.rocks = rocks;
    // How "deep" the frog's current spot is: 1 = deep (full speed), lower = shallow (slower)
    const wade = 0.45 + 0.55 * depthAt(this.x, this.y);

    // While swimming in or out through the shallows, leave a small ripple every 0.28s
    if ((this.state === "swimmingIn" || this.state === "swimmingOut") && wade < 0.8) {
      this.wadeTimer = (this.wadeTimer ?? 0) - dt;
      if (this.wadeTimer <= 0) {
        this.wadeTimer = 0.28;
        this.waterRippleEvents.push({ x: this.x, y: this.y + 4, intensity: 0.25 });
      }
    }

    this.bobPhase += dt * 4;
    if (this.state === "swimmingIn" || this.state === "swimmingOut" || this.state === "leaving") {
      this.swimPhase += dt * 18;
    }

    if (this.state === "waiting") {
      if (!enabled || lilyPads.length === 0) return;
      this.waitTimer -= dt;
      if (this.waitTimer <= 0) this.enter(width, height, lilyPads);
      return;
    }

    if (this.state === "swimmingIn") {
      const target = this.targetPad;
      const dx = target.x - this.x;
      const dy = target.y - this.y;
      const distance = Math.hypot(dx, dy);
      this.angle = Math.atan2(dy, dx);
      if (distance <= target.radius * 1.15) {
        this.beginHop(
          { x: this.x, y: this.y },
          {
            x: target.x + Math.cos(target.notchAngle) * target.radius * 0.2,
            y: target.y + Math.sin(target.notchAngle) * target.radius * 0.2
          },
          "perching"
        );
      } else {
        this.moveTowards(dx, dy, 108 * wade, dt);
      }
      return;
    }

    if (this.state === "hoppingToPad" || this.state === "hoppingToWater") {
      this.updateHop(dt);
      return;
    }

    if (this.state === "treading") {
      // Frog has just dropped into the water: it floats in place for a moment
      // before it swims away.
      this.waitTimer -= dt;

      // A small, fainter follow-up ripple as the water settles
      if (!this.settleRippleDone && this.waitTimer < this.treadDuration * 0.5) {
        this.settleRippleDone = true;
        this.waterRippleEvents.push({ x: this.x, y: this.y + 4, intensity: 0.7 });
      }

      if (this.waitTimer <= 0) this.state = "swimmingOut";
      return;
    }

    if (this.state === "perching") {
        // Ride along with the floating pad
        if (this.padAnchor && this.targetPad) {
          this.x += this.targetPad.x - this.padAnchor.x;
          this.y += this.targetPad.y - this.padAnchor.y;
          this.padAnchor = { x: this.targetPad.x, y: this.targetPad.y };
        }
        this.waitTimer -= dt;
      if (this.waitTimer <= 0) {
        const pad = this.targetPad;
        this.beginHop(
          { x: this.x, y: this.y },
          {
            x: pad.x + this.exitSide * pad.radius * 1.45,
            y: pad.y + pad.radius * 0.45
          },
          "swimmingOut"
        );
        this.state = "hoppingToWater";
      }
      return;
    }

    if (this.state === "swimmingOut") {
      const targetX = this.exitSide < 0 ? -45 : width + 45;
      const targetY = clamp(this.y + Math.sin(this.bobPhase) * 0.4, 25, height - 25);
      const dx = targetX - this.x;
      const dy = targetY - this.y;
      this.angle = Math.atan2(dy, dx);
      this.moveTowards(dx, dy, 135 * wade, dt);

      if ((this.exitSide < 0 && this.x < -35) || (this.exitSide > 0 && this.x > width + 35)) {
        this.state = "waiting";
        this.waitTimer = 4 + Math.random() * 11;
      }
    }

      if (this.state === "leaving") {
        this.moveTowards(Math.cos(this.angle) * 100, Math.sin(this.angle) * 100, 135, dt);

      if (
        this.x < -45 ||
        this.x > width + 45 ||
        this.y < -45 ||
        this.y > height + 45
      ) {
        this.state = "waiting";
        this.waitTimer = 4 + Math.random() * 11;
      }
    }
  }

    enter(width, height, lilyPads) {
    this.exitSide = Math.random() < 0.5 ? -1 : 1;
    this.x = this.exitSide < 0 ? -32 : width + 32;
    this.y = height * (0.25 + Math.random() * 0.5);
    const roomy = lilyPads.filter(pad => pad.radius >= 34);
    const pool = roomy.length ? roomy : lilyPads;
    this.targetPad = pool[Math.floor(Math.random() * pool.length)];
    this.state = "swimmingIn";
    }

  disableLilyPads() {
    if (this.state === "perching" && this.targetPad) {
      // The pad vanished under the frog: it drops into the water with a splash,
      // treads water for a beat, then swims away.
      this.exitSide = Math.cos(this.angle) < 0 ? -1 : 1;

      this.emitWaterEntrySplash(this.x, this.y);

      this.targetPad = null;
      this.padAnchor = null;
      this.treadDuration = 0.45 + Math.random() * 0.25;  // buffer before swimming away
      this.waitTimer = this.treadDuration;
      this.settleRippleDone = false;
      this.state = "treading";
      return;
    }
    if (this.state === "swimmingIn" || this.state === "hoppingToPad") {
      this.targetPad = null;
      this.state = "leaving";
    }
  }

  applyWaterPush(ax, ay, dt) {
    const step = Math.min(dt, 0.05);
    const inWater =
      this.state === "swimmingIn" ||
      this.state === "swimmingOut" ||
      this.state === "leaving" ||
      this.state === "treading";

    if (!inWater) {
      // On a pad / mid-hop / offscreen: ease any sway back to zero
      const k = Math.min(1, step * 12);
      this.swayX -= this.swayX * k;
      this.swayY -= this.swayY * k;
      this.swayVx = 0;
      this.swayVy = 0;
      return;
    }

    this.swayVx += (ax * FROG_PUSH - FROG_SPRING * this.swayX - FROG_DAMPING * this.swayVx) * step;
    this.swayVy += (ay * FROG_PUSH - FROG_SPRING * this.swayY - FROG_DAMPING * this.swayVy) * step;
    this.swayX += this.swayVx * step;
    this.swayY += this.swayVy * step;

    const drift = Math.hypot(this.swayX, this.swayY);
    if (drift > FROG_MAX_DRIFT) {
      const k = FROG_MAX_DRIFT / drift;
      this.swayX *= k;
      this.swayY *= k;
    }
  }

  emitWaterEntrySplash(x, y) {
    this.waterRippleEvents.push(
      { x, y, intensity: 3.0 },
      { x: x - 12, y: y + 7, intensity: 1.4 },
      { x: x + 12, y: y + 7, intensity: 1.4 }
    );
    this.splashEvents.push({ x, y, power: 1.4 });
  }

  moveTowards(dx, dy, speed, dt) {
    const distance = Math.hypot(dx, dy);
    if (distance === 0) return;

    const dir = this.steerAroundRocks(dx / distance, dy / distance);
    this.angle = Math.atan2(dir.y, dir.x);

    const step = Math.min(distance, speed * dt);
    this.x += dir.x * step;
    this.y += dir.y * step;
    this.pushOutOfRocks();
  }

  // Bends the desired heading away from rocks that are ahead of the frog.
  steerAroundRocks(dirX, dirY) {
    let sx = dirX, sy = dirY;
    for (const rock of this.rocks ?? []) {
      const ox = rock.x - this.x;
      const oy = rock.y - this.y;
      const od = Math.hypot(ox, oy);
      const safe = rock.r * FROG_ROCK_SCALE + FROG_ROCK_MARGIN;
      if (od < 0.001 || od > safe + FROG_ROCK_LOOKAHEAD) continue;
      if ((ox * dirX + oy * dirY) / od < -0.2) continue;   // rock is behind us

      const strength = clamp(1 - (od - safe) / FROG_ROCK_LOOKAHEAD, 0, 1);
      // Slide along the side of the rock we are already heading past
      const cross = dirX * oy - dirY * ox;
      const px = cross > 0 ? dirY : -dirY;
      const py = cross > 0 ? -dirX : dirX;
      sx += px * strength * 2.2 - (ox / od) * strength * 0.8;
      sy += py * strength * 2.2 - (oy / od) * strength * 0.8;
    }
    const len = Math.hypot(sx, sy) || 1;
    return { x: sx / len, y: sy / len };
  }

  // Hard guarantee: the frog is never left inside a rock.
  pushOutOfRocks() {
    for (const rock of this.rocks ?? []) {
      const dx = this.x - rock.x;
      const dy = this.y - rock.y;
      const d = Math.hypot(dx, dy) || 0.001;
      const min = rock.r * FROG_ROCK_SCALE + FROG_ROCK_MARGIN * 0.5;
      if (d < min) {
        this.x = rock.x + (dx / d) * min;
        this.y = rock.y + (dy / d) * min;
      }
    }
  }

  beginHop(from, to, nextState, rippleIntensity = 0.18, rippleOnLanding = false) {
    // Bake any wave sway into the start point so the hop doesn't pop
    if (this.swayX || this.swayY) {
      from = { x: from.x + this.swayX, y: from.y + this.swayY };
      this.swayX = this.swayY = this.swayVx = this.swayVy = 0;
    }
    this.hopStart = from;
    this.hopEnd = to;
    this.hopTime = 0;
    this.hopDuration = 0.45 + Math.random() * 0.2;
    this.landingRipple = rippleOnLanding
      ? { x: to.x, y: to.y, intensity: rippleIntensity }
      : null;

    // Pad take-off ripple only; hops into the water splash on landing instead
    if (!rippleOnLanding && nextState === "perching") {
      this.waterRippleEvents.push({
        x: from.x,
        y: from.y,
        intensity: rippleIntensity
      });
    }

    this.state = nextState === "perching" ? "hoppingToPad" : "hoppingToWater";
  }

  consumeWaterRippleEvents() {
    return this.waterRippleEvents.splice(0);
  }

  consumeSplashEvents() {
    return this.splashEvents.splice(0);
  }

  updateHop(dt) {
    this.hopTime += dt;
    const progress = clamp(this.hopTime / this.hopDuration, 0, 1);
    const eased = easeInOut(progress);
    this.x = lerp(this.hopStart.x, this.hopEnd.x, eased);
    this.y = lerp(this.hopStart.y, this.hopEnd.y, eased) -
      Math.sin(progress * Math.PI) * 34;
    this.angle = Math.atan2(
      this.hopEnd.y - this.hopStart.y,
      this.hopEnd.x - this.hopStart.x
    );

    if (progress < 1) return;

    this.x = this.hopEnd.x;
    this.y = this.hopEnd.y;
    if (this.landingRipple) {
      this.waterRippleEvents.push(this.landingRipple);
      this.landingRipple = null;
    }
    if (this.state === "hoppingToPad") {
      this.state = "perching";
      this.waitTimer = 2 + Math.random() * 5;
      this.padAnchor = this.targetPad
        ? { x: this.targetPad.x, y: this.targetPad.y }
        : null;
    } else {
      // jumped off a pad under its own power: same splash as a vanishing pad
      this.emitWaterEntrySplash(this.x, this.y);
      this.state = "swimmingOut";
    }
  }

  draw(ctx) {
    if (this.state === "waiting") return;

    const airborne = this.state === "hoppingToPad" || this.state === "hoppingToWater";
    const swimming =
      this.state === "swimmingIn" ||
      this.state === "swimmingOut" ||
      this.state === "leaving";
    const bob = this.state === "perching"
      ? Math.sin(this.bobPhase) * 1.2
      : this.state === "treading"
        ? Math.sin(this.bobPhase * 1.5) * 1.6
        : swimming ? Math.sin(this.swimPhase * 2) * 1.1 : 0;
    ctx.save();
    ctx.translate(this.x + this.swayX, this.y + this.swayY + bob);
    const facingLeft = Math.cos(this.angle) < 0;
    ctx.scale(facingLeft ? -1.3 : 1.3, 1.3);

    ctx.fillStyle = "rgba(0, 0, 0, 0.2)";
    ctx.beginPath();
    ctx.ellipse(0, airborne ? 15 : 8, 13, airborne ? 4 : 6, 0, 0, Math.PI * 2);
    ctx.fill();

    const kick = swimming ? (1 - Math.cos(this.swimPhase)) * 0.5 : 0;
    this.drawHindLeg(ctx, -1, kick);
    this.drawHindLeg(ctx, 1, kick);

    ctx.fillStyle = this.color;
    ctx.beginPath();
    ctx.ellipse(-2, 0, 11, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(7, -1, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#d8f09a";
    ctx.beginPath();
    ctx.arc(8, -5, 2.5, 0, Math.PI * 2);
    ctx.arc(12, -4, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#152419";
    ctx.beginPath();
    ctx.arc(9, -5, 1, 0, Math.PI * 2);
    ctx.arc(13, -4, 1, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = this.color;
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(3, 3);
    ctx.lineTo(9, 8);
    ctx.moveTo(-2, 4);
    ctx.lineTo(3, 9);
    ctx.stroke();

    ctx.restore();
  }

  drawHindLeg(ctx, side, kick) {
    ctx.strokeStyle = this.color;
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-6, side * 3);
    ctx.quadraticCurveTo(-10, side * (8 + kick * 2), -13 - kick * 4, side * (8 + kick * 3));
    ctx.lineTo(-14 - kick * 8, side * (10 + kick * 7));
    ctx.stroke();

    const footX = -14 - kick * 8;
    const footY = side * (10 + kick * 7);
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.moveTo(footX, footY);
    ctx.lineTo(footX - 4, footY - side * 3);
    ctx.moveTo(footX, footY);
    ctx.lineTo(footX - 5, footY);
    ctx.moveTo(footX, footY);
    ctx.lineTo(footX - 4, footY + side * 3);
    ctx.stroke();
  }
}
