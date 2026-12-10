import { FrogNpc } from "./simulation/FrogNpc.js";

export function createPondSimulation(THREE, input) {
// --------------------------------------------------------------------
      // 1. ENGINE CONFIG & ATMOSPHERE THEMES
      // --------------------------------------------------------------------
      const config = {
        theme: 'day',
        flowSpeed: 0.5,
        reflectionIntensity: 1.0,
        fishCount: 14,
        rippleForceMultiplier: 0.9,
        enableLilies: true,
        interactionMode: 'ripple', // ripple or food
        soundEnabled: false
      };

      const themes = {
        day: {
          waterBase: new THREE.Color('#0d3d4b'),
          waterDeep: new THREE.Color('#031820'),
          skyColor: new THREE.Color('#70d4f5'),
          caustics: 'rgba(180, 245, 255, 0.04)',
          pebbles: ['#1e3d48', '#15333d', '#284b57', '#102831']
        },
        twilight: {
          waterBase: new THREE.Color('#191c38'),
          waterDeep: new THREE.Color('#080916'),
          skyColor: new THREE.Color('#f472b6'),
          caustics: 'rgba(240, 190, 255, 0.05)',
          pebbles: ['#292941', '#1d1d32', '#363650', '#131322']
        },
        night: {
          waterBase: new THREE.Color('#05101a'),
          waterDeep: new THREE.Color('#010408'),
          skyColor: new THREE.Color('#38bdf8'),
          caustics: 'rgba(50, 220, 210, 0.05)',
          pebbles: ['#10232d', '#091923', '#18313d', '#061219']
        },
        moss: {
          waterBase: new THREE.Color('#0a291a'),
          waterDeep: new THREE.Color('#02120b'),
          skyColor: new THREE.Color('#a7f3d0'),
          caustics: 'rgba(180, 255, 190, 0.04)',
          pebbles: ['#1c3025', '#12251b', '#294031', '#0c1a12']
        }
      };

      // --------------------------------------------------------------------
      // 2. THREE.JS & WEBGL SETUP
      // --------------------------------------------------------------------
      const canvas = document.getElementById('webglCanvas');
      const renderer = new THREE.WebGLRenderer({
        canvas: canvas,
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false
      });

      let dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      renderer.setSize(window.innerWidth, window.innerHeight);

      // Main Screen Camera & Scene
      const scene = new THREE.Scene();
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

      // Dual-Pass Underwater RenderTarget Buffer
      const renderTargetWidth = Math.floor(window.innerWidth * dpr);
      const renderTargetHeight = Math.floor(window.innerHeight * dpr);
      const underwaterRenderTarget = new THREE.WebGLRenderTarget(renderTargetWidth, renderTargetHeight, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat
      });

      // Offscreen Underwater 2D Canvas Scene
      const uwCanvas = document.createElement('canvas');
      const uwCtx = uwCanvas.getContext('2d');
      uwCanvas.width = renderTargetWidth;
      uwCanvas.height = renderTargetHeight;

      const foregroundCanvas = document.getElementById('pondForegroundCanvas');
      const foregroundCtx = foregroundCanvas.getContext('2d');
      foregroundCanvas.width = renderTargetWidth;
      foregroundCanvas.height = renderTargetHeight;

      const uwTexture = new THREE.CanvasTexture(uwCanvas);
      uwTexture.minFilter = THREE.LinearFilter;
      uwTexture.magFilter = THREE.LinearFilter;
      uwTexture.premultiplyAlpha = true;   // transparent canvas composites cleanly
      // Rock silhouette canvas: sampled by the water shader for reflection + shadow
      const rockCanvas = document.createElement('canvas');
      rockCanvas.width = renderTargetWidth;
      rockCanvas.height = renderTargetHeight;
      const rockCtx = rockCanvas.getContext('2d');
      const rockTexture = new THREE.CanvasTexture(rockCanvas);
      rockTexture.minFilter = THREE.LinearFilter;
      rockTexture.magFilter = THREE.LinearFilter;
      rockTexture.premultiplyAlpha = true;
      let rockReflDirty = true;

      // --------------------------------------------------------------------
      // 3. GPU WATER SHADER MATERIAL (HIGH-RES ANALYTIC VECTOR WAVES)
      // --------------------------------------------------------------------
      const MAX_RIPPLES = 32;
      const rippleData = new Float32Array(MAX_RIPPLES * 4); // x, y, age, intensity
      let activeRippleCount = 0;
      const MAX_SPLASH_WAVES = 8;
      const SPLASH_WAVE_LIFE = 2.6;
      const splashWaveData = new Float32Array(MAX_SPLASH_WAVES * 4); // x, y, age, intensity
      const splashDirData = new Float32Array(MAX_SPLASH_WAVES * 4);  // dirX, dirY, 0, 0
      let splashWaves = [];

      const waterVertexShader = `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position, 1.0);
        }
      `;

      const waterFragmentShader = `
        precision highp float;
        varying vec2 vUv;

        uniform sampler2D uUnderwaterTexture;
        uniform sampler2D uRockTexture;
        uniform vec2 uResolution;
        uniform float uTime;
        uniform float uFlowSpeed;
        uniform float uReflectionIntensity;
        uniform vec4 uRipples[32];
        uniform vec4 uSplashWaves[8];
        uniform vec4 uSplashDirs[8];
        uniform vec3 uWaterBase;
        uniform vec3 uWaterDeep;
        uniform vec3 uSkyColor;

        // ---------- DEPTH FIELD (mirrored in JS as waterDepthAt) ----------
        float shoreWobble(vec2 p) {
          return 0.05 * sin(p.x * 5.0 + 1.3 * sin(p.y * 3.0)) + 0.04 * sin(p.y * 7.0 + p.x * 2.0);
        }
        float shoreRadius(vec2 p) {
          float aspect = uResolution.x / uResolution.y;
          vec2 q = abs(p) / vec2(aspect * 0.5, 0.5);
          return pow(q.x * q.x * q.x + q.y * q.y * q.y, 1.0 / 3.0) + shoreWobble(p);
        }
        // 0 = shoreline, 1 = deepest. Shallow band is the outer ~25%.
        float waterDepth(vec2 p) {
          return 1.0 - smoothstep(0.2, 1.0, shoreRadius(p));
        }

        // ---------- BOTTOM (visible only in shallows) ----------
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vnoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
                    mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        float causticPattern(vec2 p, float t) {
          vec2 a = p * 10.0;
          float v = sin(a.x + t * 0.8 + sin(a.y * 1.3 + t * 0.6)) +
                    sin(a.y * 1.1 - t * 0.7 + sin(a.x * 0.9 - t * 0.5));
          v = 1.0 - abs(v * 0.5);
          return pow(clamp(v, 0.0, 1.0), 6.0);
        }
        vec3 pondBed(vec2 p) {
          float n = vnoise(p * 14.0) * 0.6 + vnoise(p * 40.0) * 0.4;
          vec3 bed = mix(uWaterBase * 1.6, uWaterBase * 2.6 + vec3(0.05, 0.05, 0.03), n);
          bed += vec3(0.55, 0.85, 0.80) * causticPattern(p, uTime * (0.4 + uFlowSpeed)) * 0.22;
          return bed;
        }

        // ---------- WAVES ----------
        float gerstner(vec2 pos, vec2 dir, float steepness, float wavelength, float speed) {
          float k = 6.2831853 / wavelength;
          float c = sqrt(9.8 / k);
          float f = k * (dot(dir, pos) - c * speed * uTime * uFlowSpeed);
          return steepness * sin(f) / k;
        }

        float getWaterHeight(vec2 pos) {
          float depth = waterDepth(pos);
          float swell = mix(0.35, 1.0, depth);   // big swells only build up in deep water
          float chop  = 1.0 - depth;             // small fast chop lives in the shallows

          float h = 0.0;
          h += gerstner(pos, normalize(vec2(1.0, 0.4)),  0.022 * swell, 0.22, 0.8);
          h += gerstner(pos, normalize(vec2(0.6, 0.8)),  0.012 * swell, 0.12, 1.1);
          h += gerstner(pos, normalize(vec2(-0.4, 0.9)), 0.008,         0.06, 1.4);
          h += gerstner(pos, normalize(vec2(-0.8, 0.5)), 0.006 * chop,  0.045, 1.7);

          for (int i = 0; i < 32; i++) {
            vec4 rip = uRipples[i];
            float age = rip.z;
            if (age <= 0.0 || age > 3.5) continue;

            vec2 ripPos = rip.xy;
            float intensity = rip.w;
            float dist = distance(pos, ripPos);

            // Shallow water: slower, quicker-dying ripples (depth taken at the ripple origin)
            float ripDepth = waterDepth(ripPos);
            float waveRadius = age * 0.27 * mix(0.55, 1.0, ripDepth);
            float waveWidth = mix(0.016, 0.034, ripDepth);
            float d = abs(dist - waveRadius);

            float temporalDamp = exp(-age * mix(1.9, 1.1, ripDepth));
            float spatialDamp = exp(-dist * 2.4);

            if (d < waveWidth * 2.5) {
              float ring = exp(-2.0 * d * d / (waveWidth * waveWidth));
              h += sin((dist - waveRadius) * mix(62.0, 32.0, ripDepth)) * intensity * 0.006 * ring *
                  temporalDamp * spatialDamp * mix(0.6, 1.0, depth);
            }
          }

          for (int i = 0; i < 8; i++) {
            vec4 sw = uSplashWaves[i];
            float sAge = sw.z;
            if (sAge <= 0.0 || sAge > 2.6) continue;

            vec2 dir = uSplashDirs[i].xy;
            vec2 rel = pos - sw.xy;
            float relLen = length(rel);
            float along = dot(rel, dir);
            float across = dot(rel, vec2(-dir.y, dir.x));

            float squash = along > 0.0 ? 0.62 : 1.7;
            float sDist = length(vec2(along * squash, across));
            float sRadius = sAge * 0.30;
            float sD = abs(sDist - sRadius);
            float sWidth = 0.03;

            float facing = relLen > 0.0001 ? along / relLen : 1.0;
            float directional = mix(0.3, 1.0, facing * 0.5 + 0.5);
            float sTemporal = exp(-sAge * 1.3);
            float sSpatial = exp(-sDist * 2.0);

            if (sD < sWidth * 2.5) {
              float sRing = exp(-2.0 * sD * sD / (sWidth * sWidth));
              h += sin((sDist - sRadius) * 38.0) * sw.w * 0.008 * sRing * directional *
                  sTemporal * sSpatial * mix(0.6, 1.0, depth);
            }
          }
          return h;
        }

        void main() {
          vec2 uv = vUv;
          float aspect = uResolution.x / uResolution.y;
          vec2 aspectUv = (vUv - 0.5) * vec2(aspect, 1.0);
          float depth = waterDepth(aspectUv);

          float eps = 0.0018;
          float hC = getWaterHeight(aspectUv);
          float hR = getWaterHeight(aspectUv + vec2(eps, 0.0));
          float hU = getWaterHeight(aspectUv + vec2(0.0, eps));
          vec3 normal = normalize(vec3((hC - hR) / eps, (hC - hU) / eps, 1.0));

          // Refraction: weak in shallows, stronger in deep water
          vec2 refractOffset = normal.xy * 0.042 * mix(0.55, 1.15, depth);
          vec2 refractUv = clamp(uv + refractOffset, 0.001, 0.999);
          vec4 uw = texture2D(uUnderwaterTexture, refractUv);   // premultiplied fish/shadows

          // Pond floor, seen through the refracted surface
          vec2 bedPos = (refractUv - 0.5) * vec2(aspect, 1.0);
          float bedVisible = pow(1.0 - depth, 1.6);
          vec3 bed = pondBed(bedPos) * bedVisible;
          vec3 column = mix(bed, uWaterDeep, smoothstep(0.0, 1.0, depth) * 0.92);

          // Fish: lose contrast and sink into the murk as the water gets deeper
          vec3 creature = mix(uw.rgb, uWaterDeep * uw.a, depth * 0.35);
          vec3 underwaterColor = creature + column * (1.0 - uw.a);

          underwaterColor = mix(underwaterColor, uWaterBase, mix(0.08, 0.34, depth));
          // ---- Stepping stones: soft shadow + wave-distorted reflection ----
          vec2 px = 1.0 / uResolution;
          vec2 reflUv = clamp(uv + vec2(0.0, 0.022) + normal.xy * 0.05, 0.001, 0.999);
          vec4 rk = texture2D(uRockTexture, reflUv) * 0.4;
          rk += texture2D(uRockTexture, clamp(reflUv + vec2( 5.0, 0.0) * px, 0.001, 0.999)) * 0.15;
          rk += texture2D(uRockTexture, clamp(reflUv + vec2(-5.0, 0.0) * px, 0.001, 0.999)) * 0.15;
          rk += texture2D(uRockTexture, clamp(reflUv + vec2(0.0,  5.0) * px, 0.001, 0.999)) * 0.15;
          rk += texture2D(uRockTexture, clamp(reflUv + vec2(0.0, -5.0) * px, 0.001, 0.999)) * 0.15;

          vec2 shUv = clamp(uv + vec2(-0.006, 0.010), 0.001, 0.999);
          float sh = texture2D(uRockTexture, shUv).a * 0.3;
          sh += texture2D(uRockTexture, clamp(shUv + vec2( 14.0, 0.0) * px, 0.001, 0.999)).a * 0.175;
          sh += texture2D(uRockTexture, clamp(shUv + vec2(-14.0, 0.0) * px, 0.001, 0.999)).a * 0.175;
          sh += texture2D(uRockTexture, clamp(shUv + vec2(0.0,  14.0) * px, 0.001, 0.999)).a * 0.175;
          sh += texture2D(uRockTexture, clamp(shUv + vec2(0.0, -14.0) * px, 0.001, 0.999)).a * 0.175;

          underwaterColor *= 1.0 - sh * 0.35;
          float reflAmt = 0.38 * mix(0.75, 1.0, depth) * clamp(uReflectionIntensity, 0.2, 1.5);
          underwaterColor = underwaterColor * (1.0 - rk.a * reflAmt) + rk.rgb * reflAmt;

          vec3 viewDir = vec3(0.0, 0.0, 1.0);
          vec3 lightDir = normalize(vec3(-0.4, 0.55, 0.75));

          float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 3.0);
          fresnel = mix(0.08, 0.62, fresnel) * uReflectionIntensity * mix(0.55, 1.0, depth);

          vec3 halfDir = normalize(lightDir + viewDir);
          float spec = pow(max(dot(normal, halfDir), 0.0), 140.0);
          vec3 specularGlint = vec3(1.0, 0.98, 0.92) * spec * 2.2 * uReflectionIntensity;

          vec3 skyReflect = uSkyColor + vec3(0.06, 0.10, 0.14) * normal.y;
          vec3 finalColor = mix(underwaterColor, skyReflect, fresnel) + specularGlint;

          // Gentle lapping highlight right at the waterline
          float rim = 1.0 - smoothstep(0.0, 0.14, depth);
          float lap = 0.5 + 0.5 * sin(depth * 90.0 - uTime * 1.2);
          finalColor += vec3(0.75, 0.95, 0.95) * rim * smoothstep(0.7, 1.0, lap) * 0.07;

          gl_FragColor = vec4(finalColor, 1.0);
        }
      `;

      const waterUniforms = {
        uUnderwaterTexture: { value: uwTexture },
        uRockTexture: { value: rockTexture },
        uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
        uTime: { value: 0 },
        uFlowSpeed: { value: config.flowSpeed },
        uReflectionIntensity: { value: config.reflectionIntensity },
        uRipples: { value: rippleData },
        uSplashWaves: { value: splashWaveData },
        uSplashDirs: { value: splashDirData },
        uWaterBase: { value: themes.day.waterBase },
        uWaterDeep: { value: themes.day.waterDeep },
        uSkyColor: { value: themes.day.skyColor }
      };

      const waterMaterial = new THREE.ShaderMaterial({
        vertexShader: waterVertexShader,
        fragmentShader: waterFragmentShader,
        uniforms: waterUniforms
      });

      const planeGeo = new THREE.PlaneGeometry(2, 2);
      const waterMesh = new THREE.Mesh(planeGeo, waterMaterial);
      scene.add(waterMesh);

      // --------------------------------------------------------------------
      // 4. INTERACTION & IDLE DETECTION SYSTEM
      // --------------------------------------------------------------------
      const visitorIdleStates = new Map();
      const visitorMotionStates = new Map();
      const visitorDipStates = new Map();
      let idleVisitors = [];
      let activeRipplesList = [];
      const handVisualStates = new Map(); // id -> { dip, ringTimer }
      let droplets = [];
      const handShadowCanvas = document.createElement('canvas');
      handShadowCanvas.width = uwCanvas.width;
      handShadowCanvas.height = uwCanvas.height;
      const handShadowCtx = handShadowCanvas.getContext('2d');

      const lmPoint = (lm, i) => ({ x: lm[i].x * window.innerWidth, y: lm[i].y * window.innerHeight });


      function updateHandVisuals(visitors, dt) {
        const activeIds = new Set();
        visitors.forEach(v => {
          if (!v.active || v.source === 'ld2450') return;
          activeIds.add(v.id);
          let s = handVisualStates.get(v.id);
          if (!s) {
            s = { dip: v.dipped ? 1 : 0, wasDipped: Boolean(v.dipped), ringTimer: 0 };
            handVisualStates.set(v.id, s);
          }
          const hasLm = v.landmarks?.length >= 21;
          const palm = hasLm ? lmPoint(v.landmarks, 9) : { x: v.x, y: v.y };
          const tips = hasLm
            ? [4, 8, 12, 16, 20].map(i => lmPoint(v.landmarks, i))
            : [{ x: v.x, y: v.y }];
          const feel = handDepthFeel(palm.x, palm.y);

          if (v.dipped && !s.wasDipped) {            // entering the water
            emitRipple(palm.x, palm.y, 2.6 * feel.ripple);
            tips.forEach(t => emitRipple(t.x, t.y, 1.3 * feel.ripple));
            emitSplash(tips, 1800, 0, 0, feel.spray);
            playWaterSound('splash', 0.25);
          } else if (!v.dipped && s.wasDipped) {     // leaving the water     // leaving the water
            emitRipple(palm.x, palm.y, 1.6);
            for (let i = 0; i < 12; i++) {
              const t = tips[i % tips.length];
              droplets.push({
                x: t.x + (Math.random() - 0.5) * 6, y: t.y,
                vx: (Math.random() - 0.5) * 50,
                h: 0, vh: 110 + Math.random() * 130,
                r: 1.5 + Math.random() * 1.8
              });
            }
            playWaterSound('splash', 0.18);
          }
          s.wasDipped = Boolean(v.dipped);
          s.dip += ((v.dipped ? 1 : 0) - s.dip) * Math.min(1, dt * 10);

          // gentle waterline rings while a hand rests in the water
          if (v.dipped && s.dip > 0.9) {
            s.ringTimer -= dt;
            if (s.ringTimer <= 0) {
              s.ringTimer = (v.moved ? 0.25 : 0.8) * feel.ring;
              tips.slice(0, 2).forEach(t => emitRipple(t.x, t.y, 0.5 * feel.ripple));
            }
          }
        });
        for (const id of handVisualStates.keys()) {
          if (!activeIds.has(id)) handVisualStates.delete(id);
        }

        droplets.forEach(d => {
          d.x += d.vx * dt;
          d.y += (d.vy ?? 0) * dt;       // splash droplets also travel in y
          d.h += d.vh * dt;
          d.vh -= 650 * dt;
          if (d.h < 0) {
            d.landed = true;
            // Hand-removal droplets have no `ripple` field, so they still always ripple
            if (d.ripple ?? true) emitRipple(d.x, d.y, d.rippleIntensity ?? 0.35);
          }
        });
        droplets = droplets.filter(d => !d.landed);
      }

      function emitRipple(px, py, intensity = 1.0) {
        // Convert screen pixel pos to UV aspect normalized space [-0.5, 0.5]
        const aspectX = (px / window.innerWidth - 0.5) * (window.innerWidth / window.innerHeight);
        const aspectY = (1.0 - py / window.innerHeight - 0.5);

        activeRipplesList.push({
          x: aspectX,
          y: aspectY,
          age: 0,
          intensity: intensity * config.rippleForceMultiplier,
          depth: waterDepthAt(px, py)
        });

        if (activeRipplesList.length > MAX_RIPPLES) {
          activeRipplesList.shift();
        }
      }

      function waterDepthAt(px, py) {
        const W = window.innerWidth, H = window.innerHeight, aspect = W / H;
        const x = (px / W - 0.5) * aspect;
        const y = 0.5 - py / H;
        const wobble = 0.05 * Math.sin(x * 5 + 1.3 * Math.sin(y * 3)) + 0.04 * Math.sin(y * 7 + x * 2);
        const qx = Math.abs(x) / (aspect * 0.5), qy = Math.abs(y) / 0.5;
        const r = Math.cbrt(qx ** 3 + qy ** 3) + wobble;
        const t = Math.min(Math.max((r - 0.2) / 0.8, 0), 1);
        return 1 - t * t * (3 - 2 * t);
      }

      function handDepthFeel(x, y) {
        const d = waterDepthAt(x, y);
        return {
          depth: d,
          ripple: 0.55 + 0.9 * d,           // ring strength: small in shallows, heavy in deep
          spray: 1.7 - 1.1 * d,             // droplet amount: lots in shallows, few in deep
          wake: 0.4 + 1.4 * d,              // strength of the travelling wave ahead of the hand
          sprayThreshold: 0.55 + 0.65 * d,  // multiplies SPLASH_MIN_SPEED: shallows splash sooner
          wakeThreshold: 1.35 - 0.85 * d,   // multiplies SPLASH_MIN_SPEED: deep builds wakes sooner
          ring: 0.6 + 0.8 * d               // resting-ring interval: quick in shallows, slow in deep
        };
      }

      // ---- Splash tuning ----
      const SPLASH_MIN_SPEED = 800;       // px/s below this: ripples only, no splash
      const SPLASH_FULL_SPEED = 2600;     // px/s at which the splash is at full strength
      const SPLASH_COOLDOWN = 0.06;       // seconds between droplet bursts per visitor
      const SPLASH_WAVE_COOLDOWN = 0.2;   // seconds between directional waves per visitor
      const SPLASH_MAX_DROPLETS = 500;
      const SPLASH_RIPPLE_CHANCE = 0.12;  // fraction of droplets that ripple on landing

      function splashLevel(speed) {
        return Math.max(0, Math.min((speed - SPLASH_MIN_SPEED) / (SPLASH_FULL_SPEED - SPLASH_MIN_SPEED), 1));
      }

      // Droplets from several points (the whole hand, not just the index tip)
      function emitSplash(points, speed, dirX = 0, dirY = 0, power = 1) {
        const level = splashLevel(speed);
        const strength = (0.4 + 1.6 * level) * power;
        const total = 6 + 24 * level * power;
        const perPoint = Math.max(1, Math.round(total / points.length));
        const hasDir = Math.hypot(dirX, dirY) > 1;
        const heading = hasDir ? Math.atan2(dirY, dirX) : 0;

        points.forEach(p => {
          for (let i = 0; i < perPoint; i++) {
            // Moving: spray forward in a cone. Stationary: spray outward in a ring.
            const angle = hasDir
              ? heading + (Math.random() - 0.5) * 1.6
              : Math.random() * Math.PI * 2;
            const v = (60 + Math.random() * 180) * (0.5 + strength * 0.6);

            droplets.push({
              x: p.x + (Math.random() - 0.5) * 10,
              y: p.y + (Math.random() - 0.5) * 10,
              vx: Math.cos(angle) * v,
              vy: Math.sin(angle) * v,
              h: 2 + Math.random() * 6,
              vh: (90 + Math.random() * 160) * (0.6 + strength * 0.4),
              r: 1.2 + Math.random() * 1.6 * (0.7 + strength * 0.3),
              ripple: Math.random() < SPLASH_RIPPLE_CHANCE,
              rippleIntensity: 0.25
            });
          }
        });

        if (droplets.length > SPLASH_MAX_DROPLETS) {
          droplets.splice(0, droplets.length - SPLASH_MAX_DROPLETS);
        }
      }

      // Ring of droplets that shoot up and outward (takeoff / landing crown)
      function emitCrown(x, y, count, power = 1) {
        for (let i = 0; i < count; i++) {
          const a = Math.random() * Math.PI * 2;
          const r = 4 + Math.random() * 8;
          const v = (40 + Math.random() * 70) * power;
          droplets.push({
            x: x + Math.cos(a) * r, y: y + Math.sin(a) * r,
            vx: Math.cos(a) * v, vy: Math.sin(a) * v,
            h: 1 + Math.random() * 4,
            vh: (150 + Math.random() * 200) * power,
            r: 1.2 + Math.random() * 1.6,
            ripple: Math.random() < 0.1,
            rippleIntensity: 0.2
          });
        }
      }

      // A small wave that travels in the direction of the disturbance
      function emitSplashWave(px, py, dirX, dirY, intensity) {
        const len = Math.hypot(dirX, dirY);
        if (len < 0.001) return;
        const aspect = window.innerWidth / window.innerHeight;
        splashWaves.push({
          x: (px / window.innerWidth - 0.5) * aspect,
          y: 0.5 - py / window.innerHeight,
          dx: dirX / len,
          dy: -dirY / len,            // screen y points down, shader y points up
          age: 0,
          intensity: intensity * config.rippleForceMultiplier
        });
        if (splashWaves.length > MAX_SPLASH_WAVES) splashWaves.shift();
      }

      function updateRipples(dt) {
        // Update ages and sync Float32Array uniform
        for (let i = 0; i < MAX_RIPPLES; i++) {
          if (i < activeRipplesList.length) {
            const r = activeRipplesList[i];
            r.age += dt;
            rippleData[i * 4 + 0] = r.x;
            rippleData[i * 4 + 1] = r.y;
            rippleData[i * 4 + 2] = r.age;
            rippleData[i * 4 + 3] = r.intensity;
          } else {
            rippleData[i * 4 + 2] = -1.0; // Inactive
          }
        }
        // Clean up expired ripples
        activeRipplesList = activeRipplesList.filter(r => r.age <= 3.5);
        // Directional splash waves
        for (let i = 0; i < MAX_SPLASH_WAVES; i++) {
          if (i < splashWaves.length) {
            const w = splashWaves[i];
            w.age += dt;
            splashWaveData[i * 4 + 0] = w.x;
            splashWaveData[i * 4 + 1] = w.y;
            splashWaveData[i * 4 + 2] = w.age;
            splashWaveData[i * 4 + 3] = w.intensity;
            splashDirData[i * 4 + 0] = w.dx;
            splashDirData[i * 4 + 1] = w.dy;
          } else {
            splashWaveData[i * 4 + 2] = -1.0;
          }
        }
        splashWaves = splashWaves.filter(w => w.age <= SPLASH_WAVE_LIFE);
      }

      function handleVisitorMove(visitor, dt) {
      const previous = visitorMotionStates.get(visitor.id);
      const dx = previous ? visitor.x - previous.x : 0;
      const dy = previous ? visitor.y - previous.y : 0;
      const distance = Math.hypot(dx, dy);
      const speed = Math.max(visitor.speed, distance);   // still drives ripples/startle

      // Real velocity in px/s, smoothed so 30fps camera updates don't flicker
      const safeDt = Math.max(dt, 0.001);
      const blend = Math.min(1, dt * 12);
      const vx = previous ? previous.vx + (dx / safeDt - previous.vx) * blend : 0;
      const vy = previous ? previous.vy + (dy / safeDt - previous.vy) * blend : 0;
      const velocity = Math.hypot(vx, vy);
      const nowSec = performance.now() / 1000;
      const state = {
        x: visitor.x,
        y: visitor.y,
        vx,
        vy,
        lastSplash: previous?.lastSplash ?? 0,
        lastWave: previous?.lastWave ?? 0
      };
      visitorMotionStates.set(visitor.id, state);

      const hasHandLandmarks = visitor.landmarks?.length >= 21;
      visitorDipStates.set(visitor.id, Boolean(visitor.dipped));

      const feel = handDepthFeel(visitor.x, visitor.y);
      const touchingWater = !hasHandLandmarks || visitor.dipped;

      // Spray: shallow water splashes at gentle speeds, deep water needs a harder slap
      if (touchingWater && velocity > SPLASH_MIN_SPEED * feel.sprayThreshold &&
          nowSec - state.lastSplash > SPLASH_COOLDOWN) {
        state.lastSplash = nowSec;
        emitSplash(getVisitorFishSpots(visitor), velocity, vx, vy, feel.spray);
      }

      // Wake: deep water is pushed into a big travelling wave even at moderate speed
      if (touchingWater && velocity > SPLASH_MIN_SPEED * feel.wakeThreshold &&
          nowSec - state.lastWave > SPLASH_WAVE_COOLDOWN) {
        state.lastWave = nowSec;
        const points = getVisitorFishSpots(visitor);
        const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
        const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
        emitSplashWave(cx, cy, vx, vy, (1.5 + 2.0 * splashLevel(velocity)) * feel.wake);
      }

      if (touchingWater) {
        touchLilyPads(visitor, vx, vy, velocity, dt);
        spookFrogs(visitor, velocity);
      }

      if (hasHandLandmarks && visitor.dipped && visitor.moved && speed > 1.5) {
        emitHandOutlineRipples(visitor, Math.min(speed * 0.08, 1.2) * feel.ripple);
      } else if (!hasHandLandmarks && visitor.moved && speed > 1.5) {
        emitRipple(visitor.x, visitor.y, Math.min(speed * 0.08, 1.2) * feel.ripple);
      }

      if (!visitor.moved) return;

      if (speed > 24) {
        triggerStartle(visitor.x, visitor.y, !hasHandLandmarks);
        playWaterSound('splash', 0.25);
      }
    }

      function handlePointerAction(px, py) {
        if (config.interactionMode === 'ripple') {
          if (bumpRocksAt(px, py)) return;   // tapped a stone
          const feel = handDepthFeel(px, py);
          emitRipple(px, py, 2.2 * feel.ripple);
          emitSplash([{ x: px, y: py }], 1800, 0, 0, 1.2 * feel.spray);
          playWaterSound('plop', 0.4);
          bumpLilyPadsAt(px, py);
        } else if (config.interactionMode === 'food') {
          if (bumpRocksAt(px, py)) return;   // food can't land on a rock
          dropFoodPellet(px, py);
          playWaterSound('plop', 0.3);
          playWaterSound('plop', 0.2);
        }
      }

      function triggerStartle(x, y, createRipple = true) {
        if (createRipple) emitRipple(x, y, 2.5);
        fishes.forEach(fish => {
          const dx = fish.x - x;
          const dy = fish.y - y;
          const dist = Math.hypot(dx, dy);
          if (dist < 260) {
            if (fish.state !== 'FLEE') {
              fish.state = 'FLEE';
              fish.fleeTimer = 1.3 + Math.random() * 0.7;
            }
            fish.fleeFrom = { x, y };
          }
        });
      }

      // Height ranges from 1 above water to 0 when the hand is dipped.
      function calculateHandDepth(visitor) {
        if (visitor.depth !== undefined) {
          return {
            heightAboveWater: visitor.depth,
            rawZ: visitor.rawZ ?? 0,
            isDipped: Boolean(visitor.dipped)
          };
        }

        if (visitor.landmarks && visitor.landmarks.length >= 21) {
          const avgZ = visitor.landmarks.reduce((sum, lm) => sum + (lm.z || 0), 0) / 21;
          return {
            heightAboveWater: 1.0,
            rawZ: avgZ,
            isDipped: false
          };
        }

        return { heightAboveWater: 1.0, rawZ: 0, isDipped: false };
      }

      function emitHandOutlineRipples(visitor, intensity) {
        if (!visitor.landmarks || visitor.landmarks.length < 21) return;

        const depthInfo = calculateHandDepth(visitor);
        const offsetX = 16 * depthInfo.heightAboveWater;
        const offsetY = 20 * depthInfo.heightAboveWater;
        const outline = [
          0, 1, 2, 3, 4, 8, 7, 6, 5, 9, 10,
          11, 12, 16, 15, 14, 13, 17, 18, 19, 20
        ];
        const sampleCount = 6;
        for (let i = 0; i < sampleCount; i++) {
          const index = outline[Math.floor(i * outline.length / sampleCount)];
          const landmark = visitor.landmarks[index];
          emitRipple(
            landmark.x * window.innerWidth + offsetX,
            landmark.y * window.innerHeight + offsetY,
            intensity
          );
        }
      }

      function getVisitorFishSpots(visitor) {
        if (visitor.landmarks?.length >= 21) {
          return [4, 8, 12, 16, 20, 5, 9, 13, 17].map(index => ({
            x: visitor.landmarks[index].x * window.innerWidth,
            y: visitor.landmarks[index].y * window.innerHeight
          }));
        }
        return [{ x: visitor.x, y: visitor.y }];
      }

      function updateVisitorIdleDetection(visitors, dt) {
        const now = Date.now();
        const activeIds = new Set();
        idleVisitors = [];

        visitors.forEach(visitor => {
          if (!visitor.active) return;
          activeIds.add(visitor.id);
          let state = visitorIdleStates.get(visitor.id);
          if (!state) {
            state = { lastMovedTime: now, idleDuration: 0, isIdle: false };
            visitorIdleStates.set(visitor.id, state);
          }

          if (visitor.moved) {
            state.lastMovedTime = now;
            state.idleDuration = 0;
            state.isIdle = false;
          } else if (now - state.lastMovedTime > 650) {
            state.idleDuration += dt;
            if (state.idleDuration > 0.45) state.isIdle = true;
          } else {
            state.idleDuration = 0;
            state.isIdle = false;
          }

          if (state.isIdle) {
            idleVisitors.push({
              id: visitor.id,
              x: visitor.x,
              y: visitor.y,
              depth: visitor.depth,
              dipped: visitor.dipped,
              landmarks: visitor.landmarks
            });
          }
        });

        for (const id of visitorIdleStates.keys()) {
          if (!activeIds.has(id)) visitorIdleStates.delete(id);
        }
        for (const id of visitorMotionStates.keys()) {
          if (!activeIds.has(id)) {
            visitorMotionStates.delete(id);
            visitorDipStates.delete(id);
          }
        }
      }

      // --------------------------------------------------------------------
      // 5. FLOATING ITEMS (FOOD & SAKURA PETALS)
      // --------------------------------------------------------------------
      let foodPellets = [];
      let lilyPads = [];
      const frogs = [new FrogNpc(), new FrogNpc()];

      function dropFoodPellet(x, y) {
        foodPellets.push({
          x: x, y: y,
          vx: (Math.random() - 0.5) * 0.4,
          vy: (Math.random() - 0.5) * 0.4,
          size: 4 + Math.random() * 1.5,
          eaten: false
        });
        checkFeedingFrenzy(x, y);
      }

      const LILY_PALETTES = [
        { center: '#6fae78', mid: '#3f7c52', edge: '#2a5c3b' }, // fresh
        { center: '#4f865c', mid: '#347247', edge: '#245535' }, // classic
        { center: '#86a463', mid: '#5d8244', edge: '#436337' }, // olive
        { center: '#52978a', mid: '#367868', edge: '#255a4e' }  // teal
      ];

      function pickLilyRadius() {
        const roll = Math.random();
        if (roll < 0.2) return 16 + Math.random() * 11;   // small
        if (roll < 0.7) return 34 + Math.random() * 16;   // medium
        return 56 + Math.random() * 28;                   // large
      }

      function createLilyPad(position, radius) {
        const small = radius < 30;
        const large = radius >= 56;

        // Shape: full round, thin slit, or wide notch
        const shapeRoll = Math.random();
        let notchHalf;
        if (small) notchHalf = shapeRoll < 0.85 ? 0 : 0.05;
        else if (shapeRoll < 0.35) notchHalf = 0;
        else if (shapeRoll < 0.6) notchHalf = 0.04 + Math.random() * 0.05;
        else notchHalf = 0.28 + Math.random() * 0.18;

        const age = small ? Math.random() * 0.25 : Math.random() * (large ? 1 : 0.75);
        const notchAngle = Math.random() * Math.PI * 2;

        const bites = [];
        if (age > 0.45) {
          const n = Math.floor(Math.random() * 3);
          for (let i = 0; i < n; i++) {
            bites.push({
              angle: Math.random() * Math.PI * 2,
              depth: 0.06 + Math.random() * 0.07,
              width: 0.12 + Math.random() * 0.1
            });
          }
        }

        let hole = null;
        if (age > 0.6 && !small && Math.random() < 0.5) {
          const a = Math.random() * Math.PI * 2;
          const d = radius * (0.3 + Math.random() * 0.3);
          hole = { x: Math.cos(a) * d, y: Math.sin(a) * d, r: radius * (0.04 + Math.random() * 0.04) };
        }

        const spots = [];
        const spotCount = small ? 0 : Math.floor(Math.random() * 4);
        for (let i = 0; i < spotCount; i++) {
          const a = Math.random() * Math.PI * 2;
          const d = Math.random() * radius * 0.65;
          spots.push({
            x: Math.cos(a) * d, y: Math.sin(a) * d,
            rx: radius * (0.08 + Math.random() * 0.12),
            ry: radius * (0.05 + Math.random() * 0.08),
            rot: Math.random() * Math.PI
          });
        }

        let dew = null;
        if (Math.random() < 0.45) {
          const a = Math.random() * Math.PI * 2;
          const d = Math.random() * radius * 0.55;
          dew = { x: Math.cos(a) * d, y: Math.sin(a) * d, r: 1.6 + Math.random() * 1.6 };
        }

        let flower = null;
        if (!small && Math.random() < (large ? 0.55 : 0.4)) {
          const typeRoll = Math.random();
          const a = notchAngle + Math.PI + (Math.random() - 0.5) * 1.2;
          const d = radius * (0.18 + Math.random() * 0.28);
          flower = {
            type: typeRoll < 0.5 ? 'white' : typeRoll < 0.85 ? 'pink' : 'bud',
            x: Math.cos(a) * d,
            y: Math.sin(a) * d,
            rot: Math.random() * Math.PI * 2,
            phase: Math.random() * Math.PI * 2
          };
        }

        return {
          x: position.x,
          y: position.y,
          homeX: position.x,          // fixed anchor the pad floats around
          homeY: position.y,
          ox: 0, oy: 0,               // ripple-driven offset from home
          vx: 0, vy: 0,               // offset velocity
          rotOffset: 0, vRot: 0,      // ripple-driven spin
          heave: 0,                   // smoothed wave height under the pad
          load: 0, loadSmooth: 0,     // frog weight (0..1)
          bounce: 0, bounceV: 0,      // landing/jump-off bob
          tiltX: 0, tiltY: 0,         // highlight shift from motion
          hvx: 0, hvy: 0,             // slide velocity of the pad's home (px/s)
          spin: 0,                    // free spin velocity (rad/s)
          lastTouch: -10,             // last time a hand/pointer touched it
          lastBump: -10,              // last pad-vs-pad or koi bump
          flowerOpen: 1,              // 0 = closed, 1 = fully open
          phase: Math.random() * Math.PI * 2,
          spinBias: (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 0.5),
          radius,
          agility: Math.max(0.65, Math.min(1.7, 48 / radius)),   // small = lighter = livelier
          rotation: Math.random() * Math.PI * 2,
          notchAngle,
          notchHalf,
          squash: 0.9 + Math.random() * 0.1,
          age,
          bites,
          hole,
          spots,
          dew,
          flower,
          hasFlower: Boolean(flower),
          veinCount: 9 + Math.floor(Math.random() * 6),
          edgeAmp: 0.012 + Math.random() * 0.016,
          edgeFreqA: 3 + Math.floor(Math.random() * 3),
          edgeFreqB: 7 + Math.floor(Math.random() * 4),
          palette: LILY_PALETTES[small
            ? (Math.random() < 0.5 ? 0 : 2)
            : Math.floor(Math.random() * LILY_PALETTES.length)]
        };
      }

      function initLilyPads() {
        lilyPads = [];
        const count = Math.min(10, Math.floor((window.innerWidth * window.innerHeight) / 90000));
        const minGap = 24;
        const maxAttemptsPerPad = 80;

        // Place big pads first so they pack better
        const radii = Array.from({ length: count }, pickLilyRadius).sort((a, b) => b - a);

        radii.forEach(radius => {
          let position = null;

          for (let attempt = 0; attempt < maxAttemptsPerPad; attempt++) {
            const marginX = Math.min(radius + minGap, window.innerWidth / 2);
            const marginY = Math.min(radius + minGap, window.innerHeight / 2);
            const x = marginX + Math.random() * (window.innerWidth - marginX * 2);
            const y = marginY + Math.random() * (window.innerHeight - marginY * 2);
            const overlaps = lilyPads.some(pad => {
              const gap = (pad.radius < 30 || radius < 30) ? 10 : minGap;  // small pads may sit closer
              return Math.hypot(pad.x - x, pad.y - y) < pad.radius + radius + gap;
            }) || rocks.some(rock => Math.hypot(rock.x - x, rock.y - y) < rock.r + radius + 14);
            if (!overlaps) { position = { x, y }; break; }
          }

          if (position) lilyPads.push(createLilyPad(position, radius));
        });
      }

      // ---- Lily pad floating physics (tweak these) ----
      const LILY_INFLUENCE_SCALE = 1.35; // pad's ripple boundary = radius * this
      const LILY_PUSH = 650;             // how hard rings shove the pad (px/s²)
      const LILY_SPIN = 3.0;             // how much rings twist the pad
      const LILY_SPRING = 7;             // pull back toward home
      const LILY_DAMPING = 2.6;          // lower = bouncier
      const LILY_MAX_DRIFT = 14;         // max px a ripple can move a pad from home
      const LILY_HEAVE_SCALE = 0.06;     // pad swells as a wave passes under it
      // ---- Lily pad interaction tuning ----
      const LILY_SLIDE_FRICTION = 2.4;   // how fast a shoved pad stops sliding (1/s)
      const LILY_SPIN_FRICTION = 1.6;    // how fast a flicked pad stops spinning (1/s)
      const LILY_MAX_SLIDE_SPEED = 260;  // top slide speed (px/s), scaled by pad agility
      const LILY_TOUCH_ACCEL = 900;      // how hard a hand in the water shoves a pad (px/s²)

      // Hand / pointer pushing pads around while it is in the water
      function touchLilyPads(visitor, vx, vy, velocity, dt) {
        if (!config.enableLilies || lilyPads.length === 0) return;
        const nowSec = performance.now() / 1000;
        const points = getVisitorFishSpots(visitor);
        const speedFactor = Math.min(velocity / 2500, 1);
        const moving = velocity > 25;

        lilyPads.forEach(pad => {
          let totalWeight = 0, cx = 0, cy = 0;
          points.forEach(p => {
            const distance = Math.hypot(p.x - pad.x, p.y - pad.y);
            const reach = 20;
            if (distance >= pad.radius + reach) return;
            const weight = Math.min(1, (pad.radius + reach - distance) / reach);
            totalWeight += weight;
            cx += p.x * weight;
            cy += p.y * weight;
          });
          if (!totalWeight) return;
          cx /= totalWeight;
          cy /= totalWeight;

          // Moving hands shove along their motion; resting hands nudge outward
          let dirX, dirY;
          if (moving) {
            dirX = vx / velocity; dirY = vy / velocity;
          } else {
            const d = Math.hypot(pad.x - cx, pad.y - cy) || 1;
            dirX = (pad.x - cx) / d; dirY = (pad.y - cy) / d;
          }
          const power = moving ? 0.55 + speedFactor * 1.45 : 0.16;
          const contact = Math.min(1, totalWeight / 2);
          const accel = LILY_TOUCH_ACCEL * power * contact * pad.agility;
          pad.hvx += dirX * accel * dt;
          pad.hvy += dirY * accel * dt;

          // Off-centre pushes twist the pad
          const torque = ((cx - pad.x) * dirY - (cy - pad.y) * dirX) / pad.radius;
          pad.spin += torque * power * 4 * dt * pad.agility;

          // First contact: the pad dips, and a fast hand throws a little spray
          if (nowSec - pad.lastTouch > 0.3) {
            pad.bounceV -= 1.2 + speedFactor * 2;
            if (moving && speedFactor > 0.25) {
              emitSplash([{ x: cx, y: cy }], velocity, vx, vy, 0.6);
            }
          }
          pad.lastTouch = nowSec;
        });
      }

      // Click / pinch on a pad: it bobs, scoots away from the touch and twirls
      function bumpLilyPadsAt(px, py) {
        if (!config.enableLilies) return;
        lilyPads.forEach(pad => {
          const dx = pad.x - px, dy = pad.y - py;
          const d = Math.hypot(dx, dy);
          if (d > pad.radius * 0.95) return;
          const nx = d > 1 ? dx / d : 0;
          const ny = d > 1 ? dy / d : 0;
          pad.bounceV -= 3.0;
          pad.hvx += nx * 110 * pad.agility;
          pad.hvy += ny * 110 * pad.agility;
          pad.spin += pad.spinBias * 1.6 * pad.agility;
        });
      }

      // A fast hand near a perched frog scares it off the pad, away from the hand
      function spookFrogs(visitor, velocity) {
        if (velocity < 1200) return;
        frogs.forEach(frog => {
          if (frog.state !== 'perching') return;
          if (Math.hypot(frog.x - visitor.x, frog.y - visitor.y) > 120) return;
          frog.exitSide = visitor.x < frog.x ? 1 : -1;
          frog.waitTimer = 0;
        });
      }

      // Pads that drift into each other bump apart (lighter pad moves more)
      function resolveLilyPadCollisions(nowSec) {
        for (let i = 0; i < lilyPads.length; i++) {
          for (let j = i + 1; j < lilyPads.length; j++) {
            const a = lilyPads[i], b = lilyPads[j];
            const dx = b.x - a.x, dy = b.y - a.y;
            const dist = Math.hypot(dx, dy) || 0.001;
            const minDist = a.radius + b.radius + 3;
            if (dist >= minDist) continue;

            const nx = dx / dist, ny = dy / dist;
            const overlap = minDist - dist;
            const ma = a.radius * a.radius, mb = b.radius * b.radius;
            const wa = mb / (ma + mb), wb = ma / (ma + mb);

            a.homeX -= nx * overlap * wa;
            a.homeY -= ny * overlap * wa;
            b.homeX += nx * overlap * wb;
            b.homeY += ny * overlap * wb;

            const rel = (b.hvx - a.hvx) * nx + (b.hvy - a.hvy) * ny;
            if (rel < 0) {
              const j2 = -1.4 * rel;
              a.hvx -= nx * j2 * wa; a.hvy -= ny * j2 * wa;
              b.hvx += nx * j2 * wb; b.hvy += ny * j2 * wb;

              if (-rel > 25 && nowSec - Math.max(a.lastBump, b.lastBump) > 0.6) {
                a.lastBump = b.lastBump = nowSec;
                a.bounceV -= 0.8; b.bounceV -= 0.8;
                a.spin -= 0.5 * wa; b.spin += 0.5 * wb;
                emitRipple((a.x + b.x) / 2, (a.y + b.y) / 2, 0.25);
              }
            }
          }
        }
      }

      function updateLilyPads(dt) {
        if (!config.enableLilies || lilyPads.length === 0) return;

        const step = Math.min(dt, 0.05);
        const nowSec = performance.now() / 1000;
        const t = nowSec;
        const W = window.innerWidth;
        const H = window.innerHeight;
        const aspect = W / H;
        const ringWidthSq = 0.025 * 0.025; // same ring width as the water shader
        const flow = 0.35 + config.flowSpeed * 0.65;
        // Lilies close up at night and half-close at twilight
        const flowerTarget = config.theme === 'night' ? 0.05 : 1 - 0.4 * getAtmosphereDuskLevel();

        resolveLilyPadCollisions(nowSec);
        resolveLilyRockCollisions(nowSec);
        
        lilyPads.forEach(pad => {
          const px = (pad.x / W - 0.5) * aspect;
          const py = 0.5 - pad.y / H;
          const boundaryUv = (pad.radius * LILY_INFLUENCE_SCALE) / H;

          let ax = 0, ay = 0, torque = 0, wave = 0;

          for (const r of activeRipplesList) {
            if (r.age <= 0 || r.age > 3.5) continue;

            const dx = px - r.x;
            const dy = py - r.y;
            const dist = Math.hypot(dx, dy);
            const waveRadius = r.age * 0.27 * (0.55 + 0.45 * r.depth);
            const gap = Math.abs(dist - waveRadius);
            const damp = r.intensity * Math.exp(-r.age * (1.9 - 0.8 * r.depth)) * Math.exp(-dist * 2.4);

            const reach = Math.max(0, gap - boundaryUv);
            const push = damp * Math.exp((-2 * reach * reach) / ringWidthSq);
            if (push > 0.002 && dist > 1e-4) {
              ax += (dx / dist) * push * LILY_PUSH;
              ay += (-dy / dist) * push * LILY_PUSH;
              torque += push * pad.spinBias * LILY_SPIN;
            }

            wave += Math.sin((dist - waveRadius) * 45) * damp *
              Math.exp((-2 * gap * gap) / ringWidthSq);
          }

          // Koi brushing past underneath nudge the pad along their heading
          fishes.forEach(fish => {
            const d = Math.hypot(fish.x - pad.x, fish.y - pad.y);
            if (d > pad.radius + fish.length * 0.4) return;
            const fishSpeed = fish.speed * 60; // px/frame -> px/s
            if (fishSpeed < 50) return;
            const hx = Math.cos(fish.angle), hy = Math.sin(fish.angle);
            const nx = (pad.x - fish.x) / (d || 1), ny = (pad.y - fish.y) / (d || 1);
            const k = Math.min(fishSpeed / 180, 1.5) * 70 * pad.agility;
            pad.hvx += (hx * 0.7 + nx * 0.3) * k * step;
            pad.hvy += (hy * 0.7 + ny * 0.3) * k * step;
            pad.spin += (((fish.x - pad.x) * hy - (fish.y - pad.y) * hx) / pad.radius) * 0.5 * step * pad.agility;
            if (nowSec - (pad.lastFishBump ?? -10) > 1.5) {
              pad.lastFishBump = nowSec;
              pad.bounceV -= 0.9;
              emitRipple(fish.x, fish.y, 0.22);
            }
          });

          if (whiteKoi && whiteKoi.depth < 0.9 && whiteKoi.phase !== 'LEAP') {
            const d = Math.hypot(whiteKoi.x - pad.x, whiteKoi.y - pad.y);
            if (d <= pad.radius + whiteKoi.length * 0.45) {
              const fishSpeed = whiteKoi.speed * 60;
              const hx = Math.cos(whiteKoi.angle), hy = Math.sin(whiteKoi.angle);
              const nx = (pad.x - whiteKoi.x) / (d || 1);
              const ny = (pad.y - whiteKoi.y) / (d || 1);
              const k = Math.min(Math.max(fishSpeed / 180, 0.6), 1.8) * 210 * pad.agility;
              pad.hvx += (hx * 0.7 + nx * 0.3) * k * step;
              pad.hvy += (hy * 0.7 + ny * 0.3) * k * step;
              pad.spin += (
                ((whiteKoi.x - pad.x) * hy - (whiteKoi.y - pad.y) * hx) /
                pad.radius
              ) * 1.5 * step * pad.agility;

              if (nowSec - (pad.lastWhiteKoiBump ?? -10) > 1.2) {
                pad.lastWhiteKoiBump = nowSec;
                pad.bounceV -= 2.0;
                emitRipple(whiteKoi.x, whiteKoi.y, 0.75);
              }
            }
          }

          // Small pads are light and lively, big pads are sluggish
          ax *= pad.agility;
          ay *= pad.agility;
          torque *= pad.agility;
          const damping = LILY_DAMPING * (1.15 - 0.25 * pad.agility);
          const maxDrift = LILY_MAX_DRIFT * pad.agility;

          pad.vx += (ax - LILY_SPRING * pad.ox - damping * pad.vx) * step;
          pad.vy += (ay - LILY_SPRING * pad.oy - damping * pad.vy) * step;
          pad.ox += pad.vx * step;
          pad.oy += pad.vy * step;

          const drift = Math.hypot(pad.ox, pad.oy);
          if (drift > maxDrift) {
            const k = maxDrift / drift;
            pad.ox *= k;
            pad.oy *= k;
          }

          // Shoved pads actually slide: the home point itself moves, then coasts to a stop
          const slideCap = LILY_MAX_SLIDE_SPEED * pad.agility;
          const slideSpeed = Math.hypot(pad.hvx, pad.hvy);
          if (slideSpeed > slideCap) {
            pad.hvx *= slideCap / slideSpeed;
            pad.hvy *= slideCap / slideSpeed;
          }
          pad.homeX += pad.hvx * step;
          pad.homeY += pad.hvy * step;
          const friction = Math.exp(-LILY_SLIDE_FRICTION * step);
          pad.hvx *= friction;
          pad.hvy *= friction;

          // Soft walls: pads bounce gently off the screen edges
          const mx = Math.min(pad.radius * 0.6, W / 2);
          const my = Math.min(pad.radius * 0.6, H / 2);
          if (pad.homeX < mx) { pad.homeX = mx; pad.hvx = Math.abs(pad.hvx) * 0.4; }
          else if (pad.homeX > W - mx) { pad.homeX = W - mx; pad.hvx = -Math.abs(pad.hvx) * 0.4; }
          if (pad.homeY < my) { pad.homeY = my; pad.hvy = Math.abs(pad.hvy) * 0.4; }
          else if (pad.homeY > H - my) { pad.homeY = H - my; pad.hvy = -Math.abs(pad.hvy) * 0.4; }

          // Free spin from flicks, on top of the ripple-driven wobble
          pad.spin *= Math.exp(-LILY_SPIN_FRICTION * step);
          pad.rotation += pad.spin * step;

          pad.vRot += (torque - 9 * pad.rotOffset - 3 * pad.vRot) * step;
          pad.rotOffset = Math.max(-0.35, Math.min(0.35, pad.rotOffset + pad.vRot * step));

          const targetHeave = Math.max(-1, Math.min(1, wave));
          pad.heave += (targetHeave - pad.heave) * Math.min(1, step * 14);

          // Frog weight: pad settles lower while a frog sits on it
          pad.loadSmooth += (pad.load - pad.loadSmooth) * Math.min(1, step * 6);
          pad.load = 0; // the frog loop sets it again each frame

          // Landing / jump-off bob (damped spring)
          pad.bounceV += (-60 * pad.bounce - 5 * pad.bounceV) * step;
          pad.bounce += pad.bounceV * step;

          // Highlight shifts as the pad tilts with its motion (including slides)
          const tx = Math.max(-0.3, Math.min(0.3, (pad.vx + pad.hvx) / 90));
          const ty = Math.max(-0.3, Math.min(0.3, (pad.vy + pad.hvy) / 90));
          pad.tiltX += (tx - pad.tiltX) * Math.min(1, step * 5);
          pad.tiltY += (ty - pad.tiltY) * Math.min(1, step * 5);

          // Flowers open and close with the time of day
          pad.flowerOpen += (flowerTarget - pad.flowerOpen) * Math.min(1, step * 0.8);

          // Idle floating plus a slow wander with the current
          const idleX = (Math.sin(t * 0.55 + pad.phase) * 2.2 +
                         Math.sin(t * 0.23 + pad.phase * 1.7) * 1.5) * pad.agility +
                        Math.sin(t * 0.11 + pad.phase * 2.3) * 5 * flow * pad.agility;
          const idleY = (Math.cos(t * 0.47 + pad.phase * 1.3) * 2.0 +
                         Math.sin(t * 0.29 + pad.phase * 0.6) * 1.2) * pad.agility +
                        Math.cos(t * 0.09 + pad.phase * 1.9) * 4 * flow * pad.agility;
          pad.idleRot = Math.sin(t * 0.31 + pad.phase) * 0.035 * pad.agility;
          pad.rotation += pad.spinBias * 0.015 * pad.agility * step;   // very slow turn

          pad.x = pad.homeX + pad.ox + idleX;
          pad.y = pad.homeY + pad.oy + idleY;
        });
      }

      function lilyEdgeRadius(pad, a, t) {
        let k = 1 +
          pad.edgeAmp * Math.sin(a * pad.edgeFreqA + pad.phase + t * 0.5) +
          pad.edgeAmp * 0.6 * Math.sin(a * pad.edgeFreqB - pad.phase * 1.3 - t * 0.4) +
          Math.abs(pad.heave) * 0.012 * Math.sin(a * 5 + t * 2.2);
        for (const bite of pad.bites) {
          const d = Math.atan2(Math.sin(a - bite.angle), Math.cos(a - bite.angle));
          k -= bite.depth * Math.exp(-(d * d) / (bite.width * bite.width));
        }
        return pad.radius * k;
      }

      function traceLilyPath(pad, t) {
        const path = new Path2D();
        const half = pad.notchHalf;
        const start = pad.notchAngle + half;
        const end = pad.notchAngle + Math.PI * 2 - half;
        const steps = Math.max(28, Math.round(pad.radius * 0.8));

        if (half > 0) path.moveTo(0, 0);
        for (let i = 0; i <= steps; i++) {
          const a = start + (end - start) * (i / steps);
          const r = lilyEdgeRadius(pad, a, t);
          const x = Math.cos(a) * r;
          const y = Math.sin(a) * r * pad.squash;
          if (i === 0 && half === 0) path.moveTo(x, y);
          else path.lineTo(x, y);
        }
        path.closePath();

        if (pad.hole) {
          path.moveTo(pad.hole.x + pad.hole.r, pad.hole.y);
          path.arc(pad.hole.x, pad.hole.y, pad.hole.r, 0, Math.PI * 2);
        }
        return path;
      }

      function drawLilyFlower(ctx, pad, t) {
        const f = pad.flower;
        if (!f) return;
        const open = pad.flowerOpen ?? 1;
        const u = Math.max(6, Math.min(15, pad.radius * 0.18)) *
          (1 + 0.025 * Math.sin(t * 0.8 + f.phase));
        const colors = f.type === 'pink'
          ? { outer: '#f0a3c0', inner: '#fad2e1' }
          : { outer: '#f1f6ee', inner: '#ffffff' };

        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(f.rot);

        ctx.fillStyle = 'rgba(2, 12, 18, 0.18)';
        ctx.beginPath();
        ctx.ellipse(1.5, 2.5, u * 1.5, u * 1.3, 0, 0, Math.PI * 2);
        ctx.fill();

        if (f.type === 'bud' || open < 0.12) {
          ctx.fillStyle = '#3b7a4b';
          [-1, 1].forEach(s => {
            ctx.beginPath();
            ctx.ellipse(s * u * 0.3, 0, u * 0.3, u * 0.85, s * 0.35, 0, Math.PI * 2);
            ctx.fill();
          });
          ctx.fillStyle = f.type === 'white' ? '#f4f8f1' : '#f6c4d5';
          ctx.beginPath();
          ctx.ellipse(0, -u * 0.1, u * 0.38, u * 0.95, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
          ctx.beginPath();
          ctx.ellipse(-u * 0.1, -u * 0.3, u * 0.12, u * 0.4, 0, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Petals spread and lengthen as the flower opens
          const size = 0.4 + 0.6 * open;
          const spread = 0.25 + 0.75 * open;
          ctx.strokeStyle = 'rgba(60, 40, 60, 0.12)';
          ctx.lineWidth = 0.6;
          ctx.fillStyle = colors.outer;
          for (let i = 0; i < 8; i++) {
            const a = (i / 8) * Math.PI * 2;
            ctx.beginPath();
            ctx.ellipse(Math.cos(a) * u * 0.8 * spread, Math.sin(a) * u * 0.8 * spread,
              u * 1.05 * size, u * 0.4 * (0.7 + 0.3 * open), a, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
          ctx.fillStyle = colors.inner;
          for (let i = 0; i < 6; i++) {
            const a = ((i + 0.5) / 6) * Math.PI * 2;
            ctx.beginPath();
            ctx.ellipse(Math.cos(a) * u * 0.5 * spread, Math.sin(a) * u * 0.5 * spread,
              u * 0.78 * size, u * 0.32, a, 0, Math.PI * 2);
            ctx.fill();
          }
          if (open > 0.35) {
            ctx.fillStyle = '#f6b81a';
            ctx.beginPath();
            ctx.arc(0, 0, u * 0.42 * (0.6 + 0.4 * open), 0, Math.PI * 2);
            ctx.fill();
          }
          if (open > 0.6) {
            ctx.fillStyle = '#d98a0a';
            for (let i = 0; i < 8; i++) {
              const a = (i / 8) * Math.PI * 2;
              ctx.beginPath();
              ctx.arc(Math.cos(a) * u * 0.25, Math.sin(a) * u * 0.25, u * 0.07, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
        ctx.restore();
      }

      function drawLilyPad(ctx, pad, t) {
        const R = pad.radius;
        const rot = pad.rotation + pad.rotOffset + (pad.idleRot ?? 0);
        const scale = 1 + pad.heave * LILY_HEAVE_SCALE + pad.bounce * 0.09 - pad.loadSmooth * 0.035;
        const sink = pad.loadSmooth;
        const path = traceLilyPath(pad, t);
        const rule = pad.hole ? 'evenodd' : 'nonzero';

        ctx.save();
        ctx.translate(pad.x, pad.y);
        ctx.rotate(rot);
        ctx.scale(scale, scale);

        // Water meniscus ring around the pad
        const lap = Math.max(0, 0.06 + 0.035 * Math.sin(t * 1.3 + pad.phase) + sink * 0.05);
        const lapScale = 1.07 + 0.015 * Math.sin(t * 0.9 + pad.phase);
        ctx.strokeStyle = `rgba(200, 240, 245, ${lap.toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(0, 0, R * lapScale, R * pad.squash * lapScale, 0, 0, Math.PI * 2);
        ctx.stroke();

        // Light offset in the pad's own rotated space (light comes from top-left)
        const cosR = Math.cos(-rot), sinR = Math.sin(-rot);
        const lx = -0.30 + pad.tiltX, ly = -0.34 + pad.tiltY;
        const hx = (lx * cosR - ly * sinR) * R * 0.55;
        const hy = (lx * sinR + ly * cosR) * R * 0.55;

        const grad = ctx.createRadialGradient(hx * 0.4, hy * 0.4, R * 0.04, 0, 0, R * 1.02);
        grad.addColorStop(0, pad.palette.center);
        grad.addColorStop(0.72, pad.palette.mid);
        grad.addColorStop(1, pad.palette.edge);

        // Body with soft shadow (shadow tightens as the pad sinks under a frog)
        ctx.shadowColor = 'rgba(2, 12, 18, 0.35)';
        ctx.shadowBlur = (9 - 3 * sink) * dpr;
        ctx.shadowOffsetX = (3 - 1.2 * sink) * dpr;
        ctx.shadowOffsetY = (4 - 1.6 * sink) * dpr;
        ctx.fillStyle = grad;
        ctx.fill(path, rule);
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;

        // Surface detail, clipped to the pad
        ctx.save();
        ctx.clip(path, rule);

        ctx.fillStyle = 'rgba(18, 48, 28, 0.14)';
        pad.spots.forEach(s => {
          ctx.beginPath();
          ctx.ellipse(s.x, s.y, s.rx, s.ry, s.rot, 0, Math.PI * 2);
          ctx.fill();
        });

        ctx.strokeStyle = 'rgba(18, 52, 30, 0.2)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        const veinSpan = Math.PI * 2 - pad.notchHalf * 2;
        for (let i = 0; i < pad.veinCount; i++) {
          const a = pad.notchAngle + pad.notchHalf + veinSpan * ((i + 0.5) / pad.veinCount);
          ctx.moveTo(Math.cos(a) * R * 0.06, Math.sin(a) * R * 0.06 * pad.squash);
          ctx.lineTo(Math.cos(a) * R * 0.9, Math.sin(a) * R * 0.9 * pad.squash);
        }
        ctx.stroke();

        // Center dimple
        ctx.fillStyle = 'rgba(20, 60, 35, 0.22)';
        ctx.beginPath();
        ctx.arc(0, 0, R * 0.07, 0, Math.PI * 2);
        ctx.fill();

        // Moving sheen
        const gloss = ctx.createRadialGradient(hx, hy, 0, hx, hy, R * 0.75);
        gloss.addColorStop(0, 'rgba(255, 255, 230, 0.16)');
        gloss.addColorStop(1, 'rgba(255, 255, 230, 0)');
        ctx.fillStyle = gloss;
        ctx.fillRect(-R * 1.2, -R * 1.2, R * 2.4, R * 2.4);

        // Older pads: brown stain creeping in from the edge
        if (pad.age > 0.35) {
          ctx.strokeStyle = `rgba(122, 98, 42, ${(pad.age * 0.4).toFixed(3)})`;
          ctx.lineWidth = R * 0.16 * pad.age + 1;
          ctx.stroke(path);
        }
        ctx.restore();

        // Thin wet rim
        ctx.strokeStyle = 'rgba(200, 245, 255, 0.16)';
        ctx.lineWidth = 1.2;
        ctx.stroke(path);

        // Dewdrop
        if (pad.dew) {
          const d = pad.dew;
          ctx.fillStyle = 'rgba(230, 248, 255, 0.5)';
          ctx.beginPath();
          ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
          ctx.beginPath();
          ctx.arc(d.x - d.r * 0.3, d.y - d.r * 0.3, d.r * 0.35, 0, Math.PI * 2);
          ctx.fill();
        }

        drawLilyFlower(ctx, pad, t);
        ctx.restore();
      }

      // Net push of all ripples/waves at a screen point, as a direction-weighted
      // strength (screen space). Used by frogs to sway with the water.
      function getWaterPush(px, py, boundaryPx = 14) {
        const W = window.innerWidth;
        const H = window.innerHeight;
        const aspect = W / H;
        const x = (px / W - 0.5) * aspect;
        const y = 0.5 - py / H;
        const boundaryUv = boundaryPx / H;
        const ringWidthSq = 0.025 * 0.025;
        const OWN_ORIGIN_RADIUS = 0.03; // ignore a ripple born right under the frog
        let ax = 0, ay = 0;

        for (const r of activeRipplesList) {
          if (r.age <= 0 || r.age > 3.5) continue;
          const dx = x - r.x;
          const dy = y - r.y;
          const dist = Math.hypot(dx, dy);
          if (dist < OWN_ORIGIN_RADIUS) continue;

          const waveRadius = r.age * 0.27 * (0.55 + 0.45 * r.depth);
          const gap = Math.abs(dist - waveRadius);
          const damp = r.intensity * Math.exp(-r.age * (1.9 - 0.8 * r.depth)) * Math.exp(-dist * 2.4);
          const reach = Math.max(0, gap - boundaryUv);
          const push = damp * Math.exp((-2 * reach * reach) / ringWidthSq);
          if (push > 0.002) {
            ax += (dx / dist) * push;    // away from the ripple origin
            ay += (-dy / dist) * push;   // screen y is flipped
          }
        }

        // Directional splash waves push along their travel direction
        for (const w of splashWaves) {
          if (w.age <= 0 || w.age > SPLASH_WAVE_LIFE) continue;
          const dist = Math.hypot(x - w.x, y - w.y);
          const gap = Math.abs(dist - w.age * 0.30);
          const damp = w.intensity * Math.exp(-w.age * 1.3) * Math.exp(-dist * 2.0);
          const reach = Math.max(0, gap - boundaryUv);
          const push = damp * Math.exp((-2 * reach * reach) / ringWidthSq);
          if (push > 0.002) {
            ax += w.dx * push;
            ay += -w.dy * push;
          }
        }

        return { ax, ay };
      }
      
      // --------------------------------------------------------------------
      // 5b. STEPPING STONES (mossy rocks forming a small crossing)
      // --------------------------------------------------------------------
      // nx/ny = position as a fraction of the screen, size = radius as a
      // fraction of min(width, height). Edit this list to change the course.
      const ROCK_LAYOUT = [
        { nx: 0.194, ny: 0.618, size: 0.045 },
        { nx: 0.321, ny: 0.505, size: 0.035 },
        { nx: 0.441, ny: 0.565, size: 0.056 },
        { nx: 0.584, ny: 0.453, size: 0.038 },
        { nx: 0.711, ny: 0.505, size: 0.050 },
        { nx: 0.831, ny: 0.393, size: 0.034 }
      ];
      const ROCK_PALETTES = [
        { hi: '#a3a496', mid: '#76786d', lo: '#4a4c43', side: '#2c2e29' }, // grey granite
        { hi: '#979a9e', mid: '#686b71', lo: '#42454b', side: '#27292d' }, // blue-grey slate
        { hi: '#aaa28b', mid: '#7a7360', lo: '#4f4a3b', side: '#2d2a22' }  // warm sandstone
      ];
      const ALGAE_COLORS = ['#6c9a3e', '#4b7a36', '#86a84a', '#355f3a'];
      const ROCK_DIM = { day: 0, twilight: 0.2, night: 0.5, moss: 0.08 };
      let rocks = [];

      function createRock(layout) {
        const N = 20;
        const p1 = Math.random() * 6.28, p2 = Math.random() * 6.28, p3 = Math.random() * 6.28;
        const pts = [];
        for (let i = 0; i < N; i++) {
          const a = (i / N) * Math.PI * 2;
          const k = 1 + 0.09 * Math.sin(2 * a + p1) + 0.06 * Math.sin(3 * a + p2) +
            0.035 * Math.sin(5 * a + p3) + (Math.random() - 0.5) * 0.05;
          pts.push({ x: Math.cos(a) * k, y: Math.sin(a) * k });
        }
        const squash = 0.74 + Math.random() * 0.18;
        const coverage = 0.55 + Math.random() * 0.45;
        const waterSide = Math.random() * Math.PI * 2;   // algae favours one side

        const patches = [];
        const patchCount = Math.round(14 + coverage * 16);
        for (let i = 0; i < patchCount; i++) {
          const a = waterSide + (Math.random() - 0.5) * Math.PI * 1.6 * (Math.random() < 0.75 ? 1 : 2.2);
          const d = 0.45 + Math.pow(Math.random(), 0.6) * 0.5;   // mostly near the edge
          const size = 0.07 + Math.random() * 0.15;
          const dotCount = 4 + Math.floor(Math.random() * 4);
          const dots = [];
          for (let j = 0; j < dotCount; j++) {
            dots.push({
              x: (Math.random() - 0.5) * 2 * size,
              y: (Math.random() - 0.5) * 2 * size,
              r: size * (0.12 + Math.random() * 0.2)
            });
          }
          patches.push({
            x: Math.cos(a) * d,
            y: Math.sin(a) * d * squash,
            r: size,
            color: ALGAE_COLORS[Math.floor(Math.random() * ALGAE_COLORS.length)],
            alpha: 0.28 + Math.random() * 0.4,
            dots
          });
        }

        const grains = [];
        for (let i = 0; i < 70; i++) {
          const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * 0.9;
          grains.push({ x: Math.cos(a) * d, y: Math.sin(a) * d * squash, r: 0.012 + Math.random() * 0.025, dark: Math.random() < 0.6 });
        }
        const cracks = [];
        const crackCount = 1 + Math.floor(Math.random() * 3);
        for (let i = 0; i < crackCount; i++) {
          const a = Math.random() * Math.PI * 2, d = Math.random() * 0.5;
          const sx = Math.cos(a) * d, sy = Math.sin(a) * d * squash;
          const h1 = Math.random() * Math.PI * 2, h2 = h1 + (Math.random() - 0.5) * 1.2;
          const l1 = 0.15 + Math.random() * 0.2, l2 = 0.1 + Math.random() * 0.2;
          cracks.push([
            { x: sx, y: sy },
            { x: sx + Math.cos(h1) * l1, y: sy + Math.sin(h1) * l1 },
            { x: sx + Math.cos(h1) * l1 + Math.cos(h2) * l2, y: sy + Math.sin(h1) * l1 + Math.sin(h2) * l2 }
          ]);
        }
        const lichen = [];
        const lichenCount = 3 + Math.floor(Math.random() * 3);
        for (let i = 0; i < lichenCount; i++) {
          const a = Math.random() * Math.PI * 2, d = Math.random() * 0.6;
          lichen.push({ x: Math.cos(a) * d, y: Math.sin(a) * d * squash, r: 0.03 + Math.random() * 0.05 });
        }

        const facets = [];
        const facetCount = 4 + Math.floor(Math.random() * 3);
        for (let i = 0; i < facetCount; i++) {
          facets.push({
            a0: Math.random() * Math.PI * 2,
            span: 0.7 + Math.random() * 1.0,
            inner: 0.1 + Math.random() * 0.35
          });
        }

        return {
          nx: layout.nx, ny: layout.ny, size: layout.size,
          x: 0, y: 0, r: 20,
          pts, squash,
          rotation: Math.random() * Math.PI * 2,
          palette: ROCK_PALETTES[Math.floor(Math.random() * ROCK_PALETTES.length)],
          patches, grains, cracks, lichen, facets,
          bounce: 0, bounceV: 0,
          lapTimer: 1 + Math.random() * 4,
          lastBump: -10
        };
      }

      function layoutRocks() {
        const W = window.innerWidth, H = window.innerHeight, m = Math.min(W, H);
        rocks.forEach(rock => {
          rock.x = rock.nx * W;
          rock.y = rock.ny * H;
          rock.r = rock.size * m;
        });
        rockReflDirty = true;
      }

      function initRocks() {
        rocks = ROCK_LAYOUT.map(createRock);
        layoutRocks();
      }

      function rockAt(px, py) {
        for (const rock of rocks) {
          const dx = px - rock.x, dy = py - rock.y;
          const c = Math.cos(-rock.rotation), s = Math.sin(-rock.rotation);
          const lx = (dx * c - dy * s) / rock.r;
          const ly = (dx * s + dy * c) / (rock.r * rock.squash);
          if (lx * lx + ly * ly < 1.1) return rock;
        }
        return null;
      }

      function bumpRocksAt(px, py) {
        const rock = rockAt(px, py);
        if (!rock) return false;
        const feel = handDepthFeel(rock.x, rock.y);
        rock.bounceV -= 2.5;
        emitRipple(rock.x, rock.y, 1.6 * feel.ripple);
        playWaterSound('plop', 0.35);
        return true;
      }

      // Evenly spaced spots around a rock's edge, in the rock's own rotated frame
      function ringSpotAroundRock(rock, i) {
        const slots = 8;
        const lap = Math.floor(i / slots);          // extra fish form an outer ring
        const a = (i % slots) / slots * Math.PI * 2 + lap * 0.4;
        const margin = 26 + lap * 20;
        const lx = Math.cos(a) * (rock.r + margin);
        const ly = Math.sin(a) * (rock.r * rock.squash + margin);
        const c = Math.cos(rock.rotation), s = Math.sin(rock.rotation);
        return { x: rock.x + lx * c - ly * s, y: rock.y + lx * s + ly * c, dipped: false };
      }

      function ringSpotAroundVisitor(visitor, i) {
        const slots = 8;
        const lap = Math.floor(i / slots);
        const angle = (i % slots) / slots * Math.PI * 2 + lap * 0.4;
        const radius = 78 + lap * 24;

        return {
          x: visitor.x + Math.cos(angle) * radius,
          y: visitor.y + Math.sin(angle) * radius,
          dipped: visitor.dipped ?? true
        };
      }

      // While a visitor is standing on a rock, koi slide around it, not under it
      function pushFishOutOfRock(fish) {
        const pad = fish.bodyWidths[2];            // keep the fat part of the body off the stone
        for (const rock of rocks) {
          const dx = fish.x - rock.x, dy = fish.y - rock.y;
          const c = Math.cos(-rock.rotation), s = Math.sin(-rock.rotation);
          const lx = dx * c - dy * s, ly = dx * s + dy * c;
          const a = rock.r * 1.1 + pad, b = rock.r * rock.squash * 1.1 + pad;
          const k = Math.hypot(lx / a, ly / b);
          if (k >= 1) continue;

          // snap to the rock's edge
          const nlx = k < 0.001 ? a : lx / k;
          const nly = k < 0.001 ? 0 : ly / k;
          const cr = Math.cos(rock.rotation), sr = Math.sin(rock.rotation);
          fish.x = rock.x + nlx * cr - nly * sr;
          fish.y = rock.y + nlx * sr + nly * cr;

          // turn along the edge, in whichever direction is closest to its heading
          let tangent = Math.atan2(fish.y - rock.y, fish.x - rock.x) + Math.PI / 2;
          let diff = tangent - fish.angle;
          while (diff < -Math.PI) diff += Math.PI * 2;
          while (diff > Math.PI) diff -= Math.PI * 2;
          if (Math.abs(diff) > Math.PI / 2) {
            tangent += Math.PI;
            diff = tangent - fish.angle;
            while (diff < -Math.PI) diff += Math.PI * 2;
            while (diff > Math.PI) diff -= Math.PI * 2;
          }
          fish.angle += diff * 0.25;
        }
      }

      function updateRocks(dt) {
        const step = Math.min(dt, 0.05);
        rocks.forEach(rock => {
          rock.bounceV += (-60 * rock.bounce - 5 * rock.bounceV) * step;
          rock.bounce += rock.bounceV * step;

          // Water lapping at the stone: a faint ripple every few seconds
          rock.lapTimer -= dt;
          if (rock.lapTimer <= 0) {
            rock.lapTimer = 3 + Math.random() * 4;
            const a = Math.random() * Math.PI * 2;
            emitRipple(rock.x + Math.cos(a) * rock.r, rock.y + Math.sin(a) * rock.r * rock.squash, 0.35);
          }
        });
      }

      // Lily pads can't drift through rocks
      function resolveLilyRockCollisions(nowSec) {
        rocks.forEach(rock => {
          lilyPads.forEach(pad => {
            const dx = pad.x - rock.x, dy = pad.y - rock.y;
            const dist = Math.hypot(dx, dy) || 0.001;
            const minDist = rock.r * 0.95 + pad.radius * 0.92 + 2;
            if (dist >= minDist) return;
            const nx = dx / dist, ny = dy / dist;
            const overlap = minDist - dist;
            pad.homeX += nx * overlap;
            pad.homeY += ny * overlap;
            const vn = pad.hvx * nx + pad.hvy * ny;
            if (vn < 0) {
              pad.hvx -= 1.5 * vn * nx;
              pad.hvy -= 1.5 * vn * ny;
              if (-vn > 25 && nowSec - pad.lastBump > 0.6) {
                pad.lastBump = nowSec;
                pad.bounceV -= 0.8;
                pad.spin += pad.spinBias * 0.4;
                emitRipple(rock.x + nx * rock.r, rock.y + ny * rock.r, 0.25);
              }
            }
          });
        });
      }

      function rockPath(rock, scale = 1) {
        const path = new Path2D();
        const n = rock.pts.length;
        const R = rock.r * scale;
        const P = i => {
          const p = rock.pts[(i + n) % n];
          return { x: p.x * R, y: p.y * R * rock.squash };
        };
        const first = P(0), last = P(n - 1);
        path.moveTo((first.x + last.x) / 2, (first.y + last.y) / 2);
        for (let i = 0; i < n; i++) {
          const p = P(i), q = P(i + 1);
          path.quadraticCurveTo(p.x, p.y, (p.x + q.x) / 2, (p.y + q.y) / 2);
        }
        path.closePath();
        return path;
      }

      function drawRockAlgae(ctx, rock, t) {
        const R = rock.r;
        rock.patches.forEach(p => {
          ctx.fillStyle = p.color;
          const px = p.x * R, py = p.y * R, pr = p.r * R;
          ctx.globalAlpha = p.alpha * 0.35;
          ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(px, py, pr * 0.66, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(px, py, pr * 0.38, 0, Math.PI * 2); ctx.fill();
          ctx.globalAlpha = Math.min(1, p.alpha * 1.3);
          p.dots.forEach(d => {
            ctx.beginPath();
            ctx.arc(px + d.x * R, py + d.y * R, d.r * R, 0, Math.PI * 2);
            ctx.fill();
          });
        });
        ctx.globalAlpha = 1;
      }

      // reflection=true draws only the flat silhouette used by the water shader
      function drawRock(ctx, rock, t, reflection = false) {
        const R = rock.r;
        const pal = rock.palette;
        const scale = 1 + rock.bounce * 0.05;
        const path = rockPath(rock);

        ctx.save();
        ctx.translate(rock.x, rock.y);
        ctx.rotate(rock.rotation);
        ctx.scale(scale, scale);

        if (reflection) {
          ctx.fillStyle = pal.mid;
          ctx.fill(path);
          ctx.save();
          ctx.clip(path);
          drawRockAlgae(ctx, rock, t);
          ctx.restore();
          ctx.restore();
          return;
        }

        // light comes from the top-left, expressed in the rock's rotated frame
        const cosR = Math.cos(-rock.rotation), sinR = Math.sin(-rock.rotation);
        const rot = (x, y) => ({ x: x * cosR - y * sinR, y: x * sinR + y * cosR });
        const hl = rot(-0.30 * R * 0.55, -0.34 * R * 0.55);
        const sideOff = rot(R * 0.05, R * 0.09);

        // meniscus ring where the stone meets the water
        ctx.strokeStyle = `rgba(200, 240, 245, ${(0.12 + 0.04 * Math.sin(t * 1.3 + rock.x)).toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.stroke(rockPath(rock, 1.09));

        // the stone's wet side face, offset away from the light
        ctx.save();
        ctx.shadowColor = 'rgba(2, 12, 18, 0.45)';
        ctx.shadowBlur = 14 * dpr;
        ctx.shadowOffsetX = 4 * dpr;
        ctx.shadowOffsetY = 6 * dpr;
        ctx.translate(sideOff.x, sideOff.y);
        ctx.fillStyle = pal.side;
        ctx.fill(path);
        ctx.restore();

        // top surface
        const grad = ctx.createRadialGradient(hl.x * 0.4, hl.y * 0.4, R * 0.05, 0, 0, R * 1.05);
        grad.addColorStop(0, pal.hi);
        grad.addColorStop(0.65, pal.mid);
        grad.addColorStop(1, pal.lo);
        ctx.fillStyle = grad;
        ctx.fill(path);

        // surface detail, clipped to the stone
        ctx.save();
        ctx.clip(path);

        const lightAngle = Math.atan2(hl.y, hl.x);
        rock.facets.forEach(f => {
          const a1 = f.a0 + f.span;
          const am = f.a0 + f.span * 0.5;
          const facing = Math.cos(am - lightAngle);   // >0 faces the light, <0 faces away
          ctx.fillStyle = facing > 0
            ? `rgba(255, 255, 240, ${(facing * 0.12).toFixed(3)})`
            : `rgba(8, 10, 8, ${(-facing * 0.16).toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(Math.cos(f.a0) * R * f.inner, Math.sin(f.a0) * R * f.inner * rock.squash);
          ctx.lineTo(Math.cos(f.a0) * R * 1.15, Math.sin(f.a0) * R * 1.15 * rock.squash);
          ctx.lineTo(Math.cos(a1) * R * 1.15, Math.sin(a1) * R * 1.15 * rock.squash);
          ctx.lineTo(Math.cos(am) * R * f.inner * 0.6, Math.sin(am) * R * f.inner * 0.6 * rock.squash);
          ctx.closePath();
          ctx.fill();
        });

        rock.grains.forEach(g => {
          ctx.fillStyle = g.dark ? 'rgba(20, 20, 15, 0.12)' : 'rgba(255, 255, 240, 0.10)';
          ctx.beginPath();
          ctx.arc(g.x * R, g.y * R, g.r * R, 0, Math.PI * 2);
          ctx.fill();
        });

        ctx.strokeStyle = 'rgba(20, 20, 14, 0.35)';
        ctx.lineWidth = 0.9;
        ctx.lineCap = 'round';
        rock.cracks.forEach(c => {
          ctx.beginPath();
          ctx.moveTo(c[0].x * R, c[0].y * R);
          ctx.lineTo(c[1].x * R, c[1].y * R);
          ctx.lineTo(c[2].x * R, c[2].y * R);
          ctx.stroke();
        });

        ctx.fillStyle = 'rgba(214, 210, 172, 0.22)';
        rock.lichen.forEach(l => {
          ctx.beginPath();
          ctx.ellipse(l.x * R, l.y * R, l.r * R, l.r * R * 0.75, 0, 0, Math.PI * 2);
          ctx.fill();
        });

        // algae: patches, then a slimy band hugging the waterline
        drawRockAlgae(ctx, rock, t);
        ctx.strokeStyle = 'rgba(58, 92, 48, 0.40)';
        ctx.lineWidth = R * 0.28;
        ctx.stroke(path);
        ctx.strokeStyle = `rgba(130, 170, 80, ${(0.2 + 0.05 * Math.sin(t * 0.9 + rock.y)).toFixed(3)})`;
        ctx.lineWidth = R * 0.07;
        ctx.stroke(path);

        const wet = ctx.createRadialGradient(0, 0, R * 0.55, 0, 0, R * 1.1);
        wet.addColorStop(0, 'rgba(10, 25, 20, 0)');
        wet.addColorStop(1, 'rgba(10, 25, 20, 0.38)');
        ctx.fillStyle = wet;
        ctx.fillRect(-R * 1.2, -R * 1.2, R * 2.4, R * 2.4);

        // soft sheen
        const sheen = ctx.createRadialGradient(hl.x, hl.y, 0, hl.x, hl.y, R * 0.6);
        sheen.addColorStop(0, 'rgba(255, 255, 235, 0.14)');
        sheen.addColorStop(1, 'rgba(255, 255, 235, 0)');
        ctx.fillStyle = sheen;
        ctx.fillRect(-R * 1.2, -R * 1.2, R * 2.4, R * 2.4);

        // darker at night
        const dim = (ROCK_DIM[config.theme] ?? 0) + 0.2 * getAtmosphereDuskLevel();
        if (dim > 0) {
          ctx.fillStyle = `rgba(4, 12, 26, ${dim})`;
          ctx.fillRect(-R * 1.2, -R * 1.2, R * 2.4, R * 2.4);
        }
        ctx.restore();

        // thin wet rim
        ctx.strokeStyle = 'rgba(200, 245, 255, 0.14)';
        ctx.lineWidth = 1.1;
        ctx.stroke(path);

        // rim light on the lit side
        const rim = ctx.createLinearGradient(hl.x * 2.2, hl.y * 2.2, -hl.x * 2.2, -hl.y * 2.2);
        rim.addColorStop(0, 'rgba(255, 255, 240, 0.38)');
        rim.addColorStop(0.5, 'rgba(255, 255, 240, 0)');
        ctx.strokeStyle = rim;
        ctx.lineWidth = 1.6;
        ctx.stroke(path);

        // wet glints
        ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.beginPath();
        ctx.ellipse(hl.x * 0.9, hl.y * 0.9, R * 0.10, R * 0.04, rock.rotation * 0 - 0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(hl.x * 0.55 + R * 0.12, hl.y * 0.55 + R * 0.05, R * 0.04, R * 0.02, -0.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
      }

      function drawRocks(ctx, t) {
        rocks.forEach(rock => drawRock(ctx, rock, t, false));
      }

      function renderRockReflection() {
        const moving = rocks.some(r => Math.abs(r.bounce) > 0.001 || Math.abs(r.bounceV) > 0.001);
        if (!moving && !rockReflDirty) return;   // static rocks: skip the texture upload
        rockReflDirty = false;
        rockCtx.setTransform(1, 0, 0, 1, 0, 0);
        rockCtx.clearRect(0, 0, rockCanvas.width, rockCanvas.height);
        rockCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const t = performance.now() / 1000;
        rocks.forEach(rock => drawRock(rockCtx, rock, t, true));
        rockTexture.needsUpdate = true;
      }
      
      // --------------------------------------------------------------------
      // 6. MULTI-SEGMENTED SKELETAL KOI FISH AI
      // --------------------------------------------------------------------
      const KOI_PATTERNS = [
        { name: 'Kohaku', base: '#f8f9fa', spots: '#e63946', secondary: null },
        { name: 'Taisho Sanke', base: '#ffffff', spots: '#d90429', secondary: '#111111' },
        { name: 'Yamabuki Ogon', base: '#ffb703', spots: '#fb8500', secondary: null },
        { name: 'Showa', base: '#1a1a1a', spots: '#e63946', secondary: '#ffffff' },
        { name: 'Asagi', base: '#457b9d', spots: '#e63946', secondary: '#e1e5f2' }
      ];

      // True if (x, y) is inside a rock (or lily pad) once `clearance` px of margin is added.
      function isBlockedByObstacle(x, y, clearance = 0, includePads = true) {
        for (const rock of rocks) {
          const dx = x - rock.x, dy = y - rock.y;
          const c = Math.cos(-rock.rotation), s = Math.sin(-rock.rotation);
          const lx = dx * c - dy * s, ly = dx * s + dy * c;
          if (Math.hypot(lx / (rock.r + clearance), ly / (rock.r * rock.squash + clearance)) < 1) return true;
        }
        if (includePads && config.enableLilies) {
          for (const pad of lilyPads) {
            if (Math.hypot(x - pad.x, y - pad.y) < pad.radius + clearance) return true;
          }
        }
        return false;
      }

      function isBodyClear(x, y, dx, dy, length, clearance) {
        for (let distance = -25; distance <= length; distance += 15) {
          if (isBlockedByObstacle(
            x - dx * distance,
            y - dy * distance,
            clearance,
            false
          )) return false;
        }
        return true;
      }

      class KoiFish {
        constructor() {
          this.reset(true);
        }

        reset(randomPos = false) {
          this.x = randomPos ? Math.random() * window.innerWidth : (Math.random() > 0.5 ? -60 : window.innerWidth + 60);
          this.y = randomPos ? Math.random() * window.innerHeight : Math.random() * window.innerHeight;
          this.length = 42 + Math.random() * 26;
          this.speed = 1.2 + Math.random() * 0.6;
          this.visitorSpeedScale = 0.85 + Math.random() * 0.3;
          this.maxSpeed = 3.0 + Math.random() * 0.6;
          this.angle = Math.random() * Math.PI * 2;

          this.pattern = KOI_PATTERNS[Math.floor(Math.random() * KOI_PATTERNS.length)];

          // 10-Joint Spine Chain
          this.numSegments = 10;
          this.segLength = this.length / this.numSegments;
          this.spine = [];
          for (let i = 0; i < this.numSegments; i++) {
            this.spine.push({
              x: this.x - Math.cos(this.angle) * i * this.segLength,
              y: this.y - Math.sin(this.angle) * i * this.segLength
            });
          }

          this.bodyWidths = [
            this.length * 0.18, // Head
            this.length * 0.25, // Shoulders
            this.length * 0.26, // Body center
            this.length * 0.23,
            this.length * 0.19,
            this.length * 0.15,
            this.length * 0.11,
            this.length * 0.08,
            this.length * 0.05,
            this.length * 0.02  // Tail base
          ];

          this.swimPhase = Math.random() * Math.PI * 2;
          this.swimFreq = 0.13;

          this.state = 'WANDER'; // WANDER, APPROACH, NIBBLE, EAT, FLEE
          this.target = { x: Math.random() * window.innerWidth, y: Math.random() * window.innerHeight };
          this.changeTargetTimer = Math.random() * 200;
          this.nibbleCooldown = 0;
          this.fleeTimer = 0;
          this.fleeFrom = null;
          this.visitorTarget = null;
          this.jump = null;           // active leap state, or null
          this.pendingJump = null;    // seconds until a scheduled leap starts
        }

        update(dt) {
        const frameScale = dt * 60;
        this.nibbleCooldown = Math.max(0, this.nibbleCooldown - dt);

        if (this.pendingJump !== null) {
          this.pendingJump -= dt;
          if (this.pendingJump <= 0) {
            this.pendingJump = null;
            if (!this.jump) this.startJump();
          }
        }

        // AI State Logic
        if (this.jump) {
          const j = this.jump;
          j.t += dt;
          const p = Math.min(j.t / j.duration, 1);
          const arc = Math.sin(p * Math.PI);
          this.speed = j.speed * (1.2 - 0.35 * arc);   // quick launch, slower at the top

          // water streaming off the body
          j.dripT -= dt;
          if (j.dripT <= 0 && droplets.length < 420) {
            j.dripT = 0.025;
            const s = this.spine[1 + Math.floor(Math.random() * (this.numSegments - 1))];
            const fwd = this.speed * 60 * 0.6;
            droplets.push({
              x: s.x + (Math.random() - 0.5) * 8,
              y: s.y + (Math.random() - 0.5) * 8,
              vx: Math.cos(this.angle) * fwd + (Math.random() - 0.5) * 30,
              vy: Math.sin(this.angle) * fwd + (Math.random() - 0.5) * 30,
              h: arc * j.height + 2,
              vh: (Math.random() - 0.3) * 60,
              r: 1.1 + Math.random() * 1.4,
              ripple: Math.random() < 0.2,
              rippleIntensity: 0.2
            });
          }

          if (p >= 1) this.land();
        } else if (this.state === 'FLEE') {
            this.fleeTimer -= dt;
            const dx = this.x - this.fleeFrom.x;
            const dy = this.y - this.fleeFrom.y;
            this.angle = Math.hypot(dx, dy) > 0.001
              ? Math.atan2(dy, dx)
              : this.angle + Math.PI;
            this.speed = this.maxSpeed * 1.5;
            if (this.fleeTimer <= 0) this.state = 'WANDER';
          } else if ((!whiteKoi || whiteKoi.isLeapEvent) && foodPellets.some(food => !food.eaten)) {
            // Food remains the priority; visitor attraction waits until all
            // available pellets have been eaten.
            let nearestFood = null;
            let minDist = 350;

            for (let food of foodPellets) {
              if (food.eaten) continue;
              const d = Math.hypot(food.x - this.x, food.y - this.y);
              if (d < minDist) {
                minDist = d;
                nearestFood = food;
              }
            }

            if (nearestFood) {
              this.state = 'EAT';
              const targetAngle = Math.atan2(nearestFood.y - this.y, nearestFood.x - this.x);
              let diff = targetAngle - this.angle;
              while (diff < -Math.PI) diff += Math.PI * 2;
              while (diff > Math.PI) diff -= Math.PI * 2;
              this.angle += diff * Math.min(1, 0.08 * frameScale);
              this.speed = 2.0;

              if (minDist < 16) {
                nearestFood.eaten = true;
                emitRipple(nearestFood.x, nearestFood.y, 1.2);
                playWaterSound('nibble', 0.5);
                this.nibbleCooldown = 0.8;
              }
            } else {
              this.wanderLogic(frameScale);
            }
          } else if (this.visitorTarget) {
            const dx = this.visitorTarget.x - this.x;
            const dy = this.visitorTarget.y - this.y;
            const dist = Math.hypot(dx, dy);
            this.state = 'APPROACH';
            const targetAngle = Math.atan2(dy, dx);

            let diff = targetAngle - this.angle;
            while (diff < -Math.PI) diff += Math.PI * 2;
            while (diff > Math.PI) diff -= Math.PI * 2;
            this.angle += diff * Math.min(1, 0.045 * frameScale);

            if (dist > 32) {
              this.speed = (0.9 + Math.sin(Date.now() * 0.003 + this.swimPhase) * 0.3) * this.visitorSpeedScale;
            } else if (this.visitorTarget.dipped) {
              this.state = 'NIBBLE';
              this.speed = 0.2 * this.visitorSpeedScale;
              if (this.nibbleCooldown <= 0) {
                this.performNibble(this.visitorTarget);
              }
            } else {
              this.state = 'HOVER';
              this.speed = (0.25 + Math.sin(this.swimPhase * 0.5) * 0.1) * this.visitorSpeedScale;
            }
          } else {
            this.wanderLogic(frameScale);
          }

          // Flow drift & position advance (koi slow a little at dusk)
          const pace = 1 - DUSK_FISH_SLOWDOWN * getAtmosphereDuskLevel();
          this.x += (Math.cos(this.angle) * this.speed * pace + config.flowSpeed * 0.2) * frameScale;
          this.y += (Math.sin(this.angle) * this.speed * pace + config.flowSpeed * 0.08) * frameScale;

          // Screen wraps
          const margin = 90;
          if (this.x < -margin) this.x = window.innerWidth + margin;
          if (this.x > window.innerWidth + margin) this.x = -margin;
          if (this.y < -margin) this.y = window.innerHeight + margin;
          if (this.y > window.innerHeight + margin) this.y = -margin;

          pushFishOutOfRock(this);

          // Spine Kinematics Propagation
          this.spine[0].x = this.x;
          this.spine[0].y = this.y;

          this.swimPhase += this.swimFreq * (this.speed * 1.2 * pace) * frameScale;
          if (this.jump) this.swimPhase += 0.22 * frameScale;      // fast tail flicking in the air

          const curl = this.jump
            ? this.jump.curlDir * 0.5 * Math.sin(this.jumpProgress() * Math.PI)
            : 0;

          for (let i = 1; i < this.numSegments; i++) {
            const prev = this.spine[i - 1];
            const curr = this.spine[i];

            let dx = curr.x - prev.x;
            let dy = curr.y - prev.y;
            let angle = Math.atan2(dy, dx);

            // Undulating tail wiggle (+ body arch while leaping)
            const wiggle = Math.sin(this.swimPhase - i * 0.45) * (0.16 * (i / this.numSegments));
            angle += wiggle + curl * (i / this.numSegments);

            curr.x = prev.x + Math.cos(angle) * this.segLength;
            curr.y = prev.y + Math.sin(angle) * this.segLength;
          }
        }

        wanderLogic(frameScale) {
          this.state = 'WANDER';
          this.changeTargetTimer -= frameScale;
          if (this.changeTargetTimer <= 0) {
            let tx, ty, tries = 0;
            do {
              tx = 100 + Math.random() * (window.innerWidth - 200);
              ty = 100 + Math.random() * (window.innerHeight - 200);
            } while (isBlockedByObstacle(tx, ty, 30, false) && ++tries < 12);
            this.target = { x: tx, y: ty };
            this.changeTargetTimer = 160 + Math.random() * 240;
          }

          const dx = this.target.x - this.x;
          const dy = this.target.y - this.y;
          const targetAngle = Math.atan2(dy, dx);

          let diff = targetAngle - this.angle;
          while (diff < -Math.PI) diff += Math.PI * 2;
          while (diff > Math.PI) diff -= Math.PI * 2;

          this.angle += diff * Math.min(1, 0.025 * frameScale);
          this.speed = 1.1 + Math.sin(this.swimPhase * 0.5) * 0.4;
        }

        performNibble(target) {
          this.nibbleCooldown = 1.1 + Math.random() * 0.7;
          emitRipple(target.x, target.y, 0.7);
          playWaterSound('nibble', 0.4);
        }

        // Jumps fly in a straight line, so sample along it for rocks and pads.
        isJumpPathClear(speed, duration) {
          const travel = speed * 60 * duration * 1.05;
          const hx = Math.cos(this.angle), hy = Math.sin(this.angle);
          const driftX = config.flowSpeed * 0.2 * 60 * duration;
          const driftY = config.flowSpeed * 0.08 * 60 * duration;
          const clearance = this.bodyWidths[2] + 10;
          const end = travel + this.length * 0.3;
          for (let d = 0; d <= end; d += 10) {
            const f = Math.min(d / travel, 1);
            if (isBlockedByObstacle(this.x + hx * d + driftX * f, this.y + hy * d + driftY * f, clearance)) {
              return false;
            }
          }
          return true;
        }

        startJump() {
          const duration = 1.0 + Math.random() * 0.4;
          const speed = 2.3 + Math.random() * 0.5;
          if (!this.isJumpPathClear(speed, duration)) return false;   // rock/pad in the way: don't jump

          this.state = 'JUMP';
          this.jump = {
            t: 0,
            duration,
            speed,
            height: 38 + this.length * 0.5,
            curlDir: Math.random() < 0.5 ? -1 : 1,
            dripT: 0
          };
          const hx = Math.cos(this.angle), hy = Math.sin(this.angle);
          emitRipple(this.x, this.y, 1.8);
          emitSplash([{ x: this.x, y: this.y }], 1800, hx * 100, hy * 100, 1.1);
          emitCrown(this.x, this.y, 10, 1.0);
          playWaterSound('splash', 0.3);
          return true;
        }

        land() {
          this.jump = null;
          this.state = 'WANDER';
          this.speed = 1.2;
          emitRipple(this.x, this.y, 2.8);
          emitRipple(this.x - Math.cos(this.angle) * 14, this.y - Math.sin(this.angle) * 14, 1.5);
          emitSplash([{ x: this.x, y: this.y }], 1800, 0, 0, 1.4);
          emitCrown(this.x, this.y, 18, 1.2);
          playWaterSound('splash', 0.35);
        }

        jumpProgress() {
          return this.jump ? Math.min(this.jump.t / this.jump.duration, 1) : 0;
        }

        isAirborne() {
          return Boolean(this.jump) && this.jumpProgress() > 0.01 && this.jumpProgress() < 0.99;
        }

        isUnderwaterVisible() {
          if (!this.jump) return true;
          const p = this.jumpProgress();
          return p < 0.1 || p > 0.9;
        }

        draw(ctx) {
          ctx.save();
          const finOff = this.length * 0.2;

          // Compute left and right body contours
          const leftPts = [];
          const rightPts = [];

          for (let i = 0; i < this.numSegments; i++) {
            const p = this.spine[i];
            let normAngle = 0;

            if (i < this.numSegments - 1) {
              const next = this.spine[i + 1];
              normAngle = Math.atan2(next.y - p.y, next.x - p.x) + Math.PI / 2;
            } else {
              const prev = this.spine[i - 1];
              normAngle = Math.atan2(p.y - prev.y, p.x - prev.x) + Math.PI / 2;
            }

            const w = this.bodyWidths[i];
            leftPts.push({ x: p.x + Math.cos(normAngle) * w, y: p.y + Math.sin(normAngle) * w });
            rightPts.push({ x: p.x - Math.cos(normAngle) * w, y: p.y - Math.sin(normAngle) * w });
          }

          // 1. Draw Fins
          ctx.fillStyle = 'rgba(245, 245, 245, 0.55)';
          const pFinBase = this.spine[2];
          const pFinAngle = Math.atan2(this.spine[3].y - this.spine[1].y, this.spine[3].x - this.spine[1].x);
          const finWiggleAmount = this.isWhiteKoi && this.phase === 'EAT' ? 0.008 : 0.2;
          const finWiggle = Math.sin(this.swimPhase * 1.4) * finWiggleAmount;

          // Pectoral Fins
          ctx.beginPath();
          ctx.ellipse(
            pFinBase.x + Math.cos(pFinAngle + Math.PI / 2) * finOff,
            pFinBase.y + Math.sin(pFinAngle + Math.PI / 2) * finOff,
            this.length * 0.32, this.length * 0.11,
            pFinAngle + Math.PI / 3 + finWiggle, 0, Math.PI * 2
          );
          ctx.fill();

          ctx.beginPath();
          ctx.ellipse(
            pFinBase.x - Math.cos(pFinAngle + Math.PI / 2) * finOff,
            pFinBase.y - Math.sin(pFinAngle + Math.PI / 2) * finOff,
            this.length * 0.32, this.length * 0.11,
            pFinAngle - Math.PI / 3 - finWiggle, 0, Math.PI * 2
          );
          ctx.fill();

          // Tail Fin
          const tailBase = this.spine[this.numSegments - 1];
          const tailPrev = this.spine[this.numSegments - 2];
          const tailAngle = Math.atan2(tailBase.y - tailPrev.y, tailBase.x - tailPrev.x);

          ctx.beginPath();
          ctx.moveTo(tailBase.x, tailBase.y);
          ctx.lineTo(
            tailBase.x + Math.cos(tailAngle + 0.5) * (this.length * 0.4),
            tailBase.y + Math.sin(tailAngle + 0.5) * (this.length * 0.4)
          );
          ctx.lineTo(
            tailBase.x + Math.cos(tailAngle) * (this.length * 0.5),
            tailBase.y + Math.sin(tailAngle) * (this.length * 0.5)
          );
          ctx.lineTo(
            tailBase.x + Math.cos(tailAngle - 0.5) * (this.length * 0.4),
            tailBase.y + Math.sin(tailAngle - 0.5) * (this.length * 0.4)
          );
          ctx.closePath();
          ctx.fill();

          // 2. Main Body Hull
          ctx.beginPath();
          ctx.moveTo(leftPts[0].x, leftPts[0].y);

          const headTip = {
            x: this.spine[0].x + Math.cos(this.angle) * this.length * 0.16,
            y: this.spine[0].y + Math.sin(this.angle) * this.length * 0.16
          };
          ctx.quadraticCurveTo(headTip.x, headTip.y, rightPts[0].x, rightPts[0].y);

          for (let i = 1; i < this.numSegments; i++) {
            ctx.lineTo(rightPts[i].x, rightPts[i].y);
          }
          ctx.lineTo(leftPts[this.numSegments - 1].x, leftPts[this.numSegments - 1].y);

          for (let i = this.numSegments - 2; i >= 0; i--) {
            ctx.lineTo(leftPts[i].x, leftPts[i].y);
          }
          ctx.closePath();

          ctx.fillStyle = this.pattern.base;
          ctx.fill();

          // 3. Pattern Markings
          ctx.save();
          ctx.clip();

          ctx.fillStyle = this.pattern.spots;
          ctx.beginPath();
          ctx.arc(this.spine[1].x, this.spine[1].y, this.bodyWidths[1] * 0.95, 0, Math.PI * 2);
          ctx.arc(this.spine[4].x, this.spine[4].y, this.bodyWidths[4] * 0.88, 0, Math.PI * 2);
          ctx.arc(this.spine[7].x, this.spine[7].y, this.bodyWidths[7] * 0.78, 0, Math.PI * 2);
          ctx.fill();

          if (this.pattern.secondary) {
            ctx.fillStyle = this.pattern.secondary;
            ctx.beginPath();
            ctx.arc(this.spine[2].x + 4, this.spine[2].y - 3, this.bodyWidths[2] * 0.65, 0, Math.PI * 2);
            ctx.arc(this.spine[5].x - 3, this.spine[5].y + 2, this.bodyWidths[5] * 0.55, 0, Math.PI * 2);
            ctx.fill();
          }

          ctx.restore();

          // Eyes
          const eyeDist = this.bodyWidths[0] * 0.72;
          ctx.fillStyle = '#050505';
          ctx.beginPath();
          ctx.arc(
            this.spine[0].x + Math.cos(this.angle + Math.PI / 3) * eyeDist,
            this.spine[0].y + Math.sin(this.angle + Math.PI / 3) * eyeDist,
            this.length * 0.04, 0, Math.PI * 2
          );
          ctx.arc(
            this.spine[0].x + Math.cos(this.angle - Math.PI / 3) * eyeDist,
            this.spine[0].y + Math.sin(this.angle - Math.PI / 3) * eyeDist,
            this.length * 0.04, 0, Math.PI * 2
          );
          ctx.fill();

          ctx.restore();
        }
      }

      let fishes = [];
      function syncFishCount() {
        while (fishes.length < config.fishCount) fishes.push(new KoiFish());
        while (fishes.length > config.fishCount) fishes.pop();
      }

      // ---- Koi leaping ----
      let koiJumpTimer = 5 + Math.random() * 6;
      let lastJumpFish = null;

      function updateKoiJumps(dt) {
        koiJumpTimer -= dt;
        if (koiJumpTimer > 0) return;
        const frenzy = whiteKoi && !whiteKoi.isLeapEvent;
        koiJumpTimer = whiteKoi
          ? 2.5 + Math.random() * 3
          : 6 + Math.random() * 14;                  // seconds until the next leap event

        const count = Math.random() < (whiteKoi ? 0.3 : 0.12) ? 2 : 1;
        let pool = fishes.filter(f =>
          !f.jump &&
          f.pendingJump === null &&
          (whiteKoi || f.state !== 'FLEE')
        );
        if (pool.length > 1) pool = pool.filter(f => f !== lastJumpFish);   // not the same koi twice in a row

        for (let i = 0; i < count && pool.length > 0; i++) {
          if (i === 0) {
            let started = false;
            while (pool.length > 0 && !started) {
              const fish = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
              if (fish.startJump()) { lastJumpFish = fish; started = true; }
            }
            if (!started) koiJumpTimer = 1.0;   // nobody had a clear path, so try again soon
          } else {
            const fish = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
            fish.pendingJump = 0.2 + Math.random() * 0.5;   // path is re-checked when it actually starts
          }
        }
      }

      // --------------------------------------------------------------------
      // RARE EVENT: THE WHITE KOI
      // --------------------------------------------------------------------
      const FRENZY_PELLETS = 10;
      const FRENZY_RADIUS = 80;
      const FRENZY_WINDOW = 4.0;
      const WHITE_KOI_COOLDOWN = 30;
      const WHITE_KOI_SIZE_MULT = 4;
      const WHITE_KOI_STAY = 10.0;
      const WHITE_KOI_DIVE_TIME = 2.6;
      const WHITE_KOI_LEAP_CHECK_SECONDS = 30;  // how often the game rolls the dice
      const WHITE_KOI_LEAP_CHANCE = 0.05;       // per roll → roughly once every ~10 min
      const LEAP_RISE_DISTANCE = 320;           // how far below/behind the leap spot it starts rising
      const LEAP_TRAVEL = 360;                  // approx. distance covered in the air
      let leapEventTimer = WHITE_KOI_LEAP_CHECK_SECONDS;

      let whiteKoi = null;
      let whiteKoiCooldown = 0;
      let recentDrops = [];

      function checkFeedingFrenzy(x, y) {
        const now = performance.now() / 1000;
        recentDrops.push({ x, y, t: now });
        recentDrops = recentDrops.filter(drop => now - drop.t <= FRENZY_WINDOW);
        if (whiteKoi || whiteKoiCooldown > 0) return;

        const cluster = recentDrops.filter(drop => Math.hypot(drop.x - x, drop.y - y) <= FRENZY_RADIUS);
        if (cluster.length >= FRENZY_PELLETS) {
          const cx = cluster.reduce((sum, drop) => sum + drop.x, 0) / cluster.length;
          const cy = cluster.reduce((sum, drop) => sum + drop.y, 0) / cluster.length;
          recentDrops = [];
          summonWhiteKoi(cx, cy);
        }
      }

      function summonWhiteKoi(tx, ty) {
        const width = window.innerWidth;
        const height = window.innerHeight;
        let dx = width / 2 - tx;
        let dy = height / 2 - ty;
        let length = Math.hypot(dx, dy);

        if (length < 120) {
          const angle = Math.random() * Math.PI * 2;
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          length = 1;
        }

        const spawn = {
          x: Math.min(width - 60, Math.max(60, tx + dx / length * 420)),
          y: Math.min(height - 60, Math.max(60, ty + dy / length * 420))
        };
        whiteKoi = new WhiteKoi(spawn, { x: tx, y: ty });
        koiJumpTimer = Math.min(koiJumpTimer, 1 + Math.random() * 2);
        emitRipple(spawn.x, spawn.y, 1.0);
      }

      class WhiteKoi extends KoiFish {
        constructor(spawn, target) {
          super();
          const averageLength = fishes.length
            ? fishes.reduce((sum, fish) => sum + fish.length, 0) / fishes.length
            : 55;

          this.length = averageLength * WHITE_KOI_SIZE_MULT;
          this.segLength = this.length / this.numSegments;
          this.bodyWidths = [
            0.18, 0.25, 0.26, 0.23, 0.19, 0.15, 0.11, 0.08, 0.05, 0.02
          ].map(ratio => ratio * this.length);
          this.pattern = {
            name: 'Shiro Muji',
            base: '#fffdf7',
            spots: 'rgba(224, 241, 248, 0.28)',
            secondary: null
          };
          this.isWhiteKoi = true;
          this.roam = null;

          this.target = { x: target.x, y: target.y };
          this.x = spawn.x;
          this.y = spawn.y;
          this.angle = Math.atan2(target.y - spawn.y, target.x - spawn.x);
          this.spine = [];
          for (let i = 0; i < this.numSegments; i++) {
            this.spine.push({
              x: this.x - Math.cos(this.angle) * i * this.segLength,
              y: this.y - Math.sin(this.angle) * i * this.segLength
            });
          }

          this.startDist = Math.max(1, Math.hypot(target.x - spawn.x, target.y - spawn.y));
          this.phase = 'RISE';
          this.depth = 1;
          this.speed = 2.5;
          this.swimFreq = 0.07;
          this.clock = 0;
          this.wakeTimer = 0;
          this.stayTimer = 0;
          this.diveT = 0;
          this.diveAngle = this.angle;
          this.finished = false;
          this.detailPhase = Math.random() * Math.PI * 2;
          this.isLeapEvent = false;
          this.leapT = 0;
          this.leapDuration = 1.6;
          this.leapHeight = 0;
          this.leapCurlDir = 1;
          this.dripT = 0;
          this.cruiseTimer = 0;
          this.alphaMul = 1;
        }

        leapProgress() {
          return this.phase === 'LEAP' ? Math.min(1, this.leapT / this.leapDuration) : 0;
        }

        isLeaping() {
          const p = this.leapProgress();
          return this.phase === 'LEAP' && p > 0.01 && p < 0.99;
        }

        // Hidden from the underwater layer while airborne (drawn on the foreground instead)
        isUnderwaterVisible() {
          if (this.phase !== 'LEAP') return true;
          const p = this.leapProgress();
          return p < 0.1 || p > 0.9;
        }

        chooseLeapLanding() {
          const width = window.innerWidth;
          const height = window.innerHeight;
          const clearance = this.bodyWidths[2] + 10;
          const distances = [
            LEAP_TRAVEL,
            LEAP_TRAVEL * 0.75,
            LEAP_TRAVEL * 1.15,
            LEAP_TRAVEL * 0.55
          ];
          const angleOffsets = [0, 0.25, -0.25, 0.5, -0.5, 0.8, -0.8];

          for (const distance of distances) {
            for (const offset of angleOffsets) {
              const angle = this.angle + offset;
              const dx = Math.cos(angle);
              const dy = Math.sin(angle);
              const x = this.x + dx * distance;
              const y = this.y + dy * distance;
              if (x < 60 || x > width - 60 || y < 60 || y > height - 60) continue;
              if (isBodyClear(x, y, dx, dy, this.length, clearance)) {
                return { x, y, angle };
              }
            }
          }
          return null;
        }

        startLeap() {
          const landing = this.chooseLeapLanding();
          if (!landing) return false;

          this.phase = 'LEAP';
          this.leapT = 0;
          this.leapDuration = 1.5 + Math.random() * 0.2;
          this.leapHeight = 70 + this.length * 0.4;
          this.leapCurlDir = Math.random() < 0.5 ? -1 : 1;
          this.angle = landing.angle;
          this.leapStart = { x: this.x, y: this.y };
          this.leapEnd = { x: landing.x, y: landing.y };
          this.leapSpeed = Math.hypot(
            landing.x - this.x,
            landing.y - this.y
          ) / this.leapDuration / 60;
          this.speed = this.leapSpeed;
          this.depth = 0;
          this.dripT = 0;
          const hx = Math.cos(this.angle);
          const hy = Math.sin(this.angle);
          emitRipple(this.x, this.y, 3.4);
          emitRipple(this.x - hx * 20, this.y - hy * 20, 2.0);
          emitSplash([{ x: this.x, y: this.y }], 2600, hx * 100, hy * 100, 1.8);
          emitCrown(this.x, this.y, 30, 1.6);
          emitSplashWave(this.x, this.y, hx, hy, 4.0);
          playWaterSound('splash', 0.6);
          return true;
        }

        finishLeap() {
          this.phase = 'CRUISE';
          this.cruiseTimer = 5 + Math.random() * 3;   // seconds swimming around at the surface
          this.wakeTimer = 0.3;
          this.roam = null;
          const hx = Math.cos(this.angle);
          const hy = Math.sin(this.angle);
          emitRipple(this.x, this.y, 4.2);
          emitRipple(this.x - hx * 24, this.y - hy * 24, 2.4);
          emitSplash([{ x: this.x, y: this.y }], 2600, 0, 0, 2.0);
          emitCrown(this.x, this.y, 36, 1.7);
          emitSplashWave(this.x, this.y, hx, hy, 4.5);
          playWaterSound('splash', 0.6);
        }

        scatterNearby() {
          fishes.forEach(fish => {
            if (fish.jump || fish.state === 'FLEE') return;
            if (Math.hypot(fish.x - this.x, fish.y - this.y) < this.length * 0.9) {
              fish.state = 'FLEE';
              fish.fleeFrom = { x: this.x, y: this.y };
              fish.fleeTimer = 1.4 + Math.random() * 0.8;
            }
          });
        }

        arrive() {
          this.phase = 'EAT';
          this.stayTimer = WHITE_KOI_STAY;
          this.wakeTimer = 0.3;
          const hx = Math.cos(this.angle);
          const hy = Math.sin(this.angle);
          emitRipple(this.x, this.y, 3.6);
          emitRipple(this.x - hx * 20, this.y - hy * 20, 2.2);
          emitSplash([{ x: this.x, y: this.y }], 2600, hx * 100, hy * 100, 1.8);
          emitCrown(this.x, this.y, 30, 1.6);
          emitSplashWave(this.x, this.y, hx, hy, 4.5);
          playWaterSound('splash', 0.6);
        }

        startDive() {
          this.phase = 'DIVE';
          this.diveT = 0;
          const cx = window.innerWidth / 2;
          const cy = window.innerHeight / 2;
          this.diveAngle = Math.hypot(cx - this.x, cy - this.y) > 100
            ? Math.atan2(cy - this.y, cx - this.x)
            : this.angle;
          const tail = this.spine[this.numSegments - 1];
          emitRipple(tail.x, tail.y, 2.2);
        }

        update(dt) {
          const frameScale = dt * 60;
          let isLeapFrame = this.phase === 'LEAP';
          this.clock += dt;
          this.wakeTimer -= dt;

          let wantedAngle = this.angle;
          let turn = 0.05;
          let targetSpeed = 2;
          let tailAmplitude = 0.16;
          let curl = 0;

          if (this.phase === 'RISE') {
            const dx = this.target.x - this.x;
            const dy = this.target.y - this.y;
            const dist = Math.hypot(dx, dy);
            wantedAngle = Math.atan2(dy, dx);
            turn = 0.12;
            targetSpeed = this.isLeapEvent ? 8.5 : (dist > this.length * 1.4 ? 5.4 : 6.6);
            tailAmplitude = 0.16;
            this.depth = Math.pow(Math.min(1, dist / this.startDist), 1.3);
            this.scatterNearby();

            if (this.wakeTimer <= 0) {
              this.wakeTimer = 0.16;
              emitRipple(this.x, this.y, 0.4 + 1.4 * (1 - this.depth));
            }
            if (dist < this.length * 0.3) {
              if (!this.isLeapEvent) {
                this.arrive();
              } else if (this.startLeap()) {
                isLeapFrame = true;
                wantedAngle = this.angle;
                turn = 0;
                targetSpeed = this.leapSpeed;
                tailAmplitude = 0.2;
              } else {
                this.arrive();
              }
            }
          } else if (this.phase === 'EAT') {
            this.depth += (0 - this.depth) * Math.min(1, frameScale * 0.2);
            this.stayTimer -= dt;
            this.scatterNearby();

            let nearestFood = null;
            let minDist = 350;
            for (const food of foodPellets) {
              if (food.eaten) continue;
              const distance = Math.hypot(food.x - this.x, food.y - this.y);
              if (distance < minDist) {
                minDist = distance;
                nearestFood = food;
              }
            }

            if (nearestFood) {
              this.roam = null;
              if (minDist > this.length * 0.5) {
                const targetAngle = Math.atan2(nearestFood.y - this.y, nearestFood.x - this.x);
                wantedAngle = targetAngle;
                turn = 0.08;
              } else {
                wantedAngle = this.angle;
                turn = 0;
              }
              targetSpeed = 2;
              tailAmplitude = 0.012;

              if (minDist < 50) {
                nearestFood.eaten = true;
                emitRipple(nearestFood.x, nearestFood.y, 1.2);
                playWaterSound('nibble', 0.5);
              }
            } else {
              const width = window.innerWidth;
              const height = window.innerHeight;
              if (!this.roam ||
                Math.hypot(this.roam.x - this.x, this.roam.y - this.y) < this.length * 0.4) {
                let tries = 0;
                let x;
                let y;
                do {
                  x = width * (0.15 + Math.random() * 0.7);
                  y = height * (0.15 + Math.random() * 0.7);
                } while (
                  Math.hypot(x - this.x, y - this.y) < this.length * 1.5 &&
                  ++tries < 8
                );
                this.roam = { x, y };
              }
              wantedAngle = Math.atan2(this.roam.y - this.y, this.roam.x - this.x);
              turn = 0.02;
              targetSpeed = 1.8;
              tailAmplitude = 0.02;
            }

            if (this.wakeTimer <= 0) {
              this.wakeTimer = 0.5;
              emitRipple(this.x, this.y, 0.9);
            }
            if (this.stayTimer <= 0) this.startDive();
          } else if (this.phase === 'LEAP') {
            this.leapT += dt;
            const p = Math.min(1, this.leapT / this.leapDuration);
            const arc = Math.sin(p * Math.PI);
            this.depth = 0;
            wantedAngle = this.angle;       // flies dead straight
            turn = 0;
            targetSpeed = this.leapSpeed;
            tailAmplitude = 0.2;
            curl = this.leapCurlDir * 0.9 * arc;   // body arches mid-air
            this.x = this.leapStart.x + (this.leapEnd.x - this.leapStart.x) * p;
            this.y = this.leapStart.y + (this.leapEnd.y - this.leapStart.y) * p;

            // water streaming off the body
            this.dripT -= dt;
            if (this.dripT <= 0 && droplets.length < 420) {
              this.dripT = 0.012;
              for (let k = 0; k < 2; k++) {
                const s = this.spine[1 + Math.floor(Math.random() * (this.numSegments - 1))];
                const fwd = this.speed * 60 * 0.5;
                droplets.push({
                  x: s.x + (Math.random() - 0.5) * 14,
                  y: s.y + (Math.random() - 0.5) * 14,
                  vx: Math.cos(this.angle) * fwd + (Math.random() - 0.5) * 50,
                  vy: Math.sin(this.angle) * fwd + (Math.random() - 0.5) * 50,
                  h: arc * this.leapHeight + 2,
                  vh: (Math.random() - 0.3) * 80,
                  r: 1.4 + Math.random() * 1.8,
                  ripple: Math.random() < 0.2,
                  rippleIntensity: 0.25
                });
              }
            }
            if (p >= 1) this.finishLeap();
          } else if (this.phase === 'CRUISE') {
            this.depth += (0 - this.depth) * Math.min(1, frameScale * 0.2);
            this.cruiseTimer -= dt;

            // Same appetite as the frenzy koi: go for the nearest pellet in range
            let nearestFood = null;
            let minDist = 350;
            for (const food of foodPellets) {
              if (food.eaten) continue;
              const distance = Math.hypot(food.x - this.x, food.y - this.y);
              if (distance < minDist) {
                minDist = distance;
                nearestFood = food;
              }
            }

            if (nearestFood) {
              this.roam = null;
              if (minDist > this.length * 0.5) {
                wantedAngle = Math.atan2(nearestFood.y - this.y, nearestFood.x - this.x);
                turn = 0.08;
              } else {
                wantedAngle = this.angle;
                turn = 0;
              }
              targetSpeed = 2;
              tailAmplitude = 0.16;

              if (minDist < 50) {
                nearestFood.eaten = true;
                emitRipple(nearestFood.x, nearestFood.y, 1.2);
                playWaterSound('nibble', 0.5);
                // let it finish the meal before diving
                this.cruiseTimer = Math.max(this.cruiseTimer, 2);
              }
            } else {
              const width = window.innerWidth;
              const height = window.innerHeight;
              if (!this.roam ||
                Math.hypot(this.roam.x - this.x, this.roam.y - this.y) < this.length * 0.4) {
                let tries = 0, x, y;
                do {
                  x = width * (0.15 + Math.random() * 0.7);
                  y = height * (0.15 + Math.random() * 0.7);
                } while (Math.hypot(x - this.x, y - this.y) < this.length * 1.5 && ++tries < 8);
                this.roam = { x, y };
              }
              wantedAngle = Math.atan2(this.roam.y - this.y, this.roam.x - this.x);
              turn = 0.03;
              targetSpeed = 2.3;
              tailAmplitude = 0.16;
            }

            if (this.wakeTimer <= 0) {
              this.wakeTimer = 0.35;
              emitRipple(this.x, this.y, 1.1);
            }
            if (this.cruiseTimer <= 0) this.startDive();
          } else if (this.phase === 'DIVE') {
            this.diveT += dt;
            const progress = Math.min(1, this.diveT / WHITE_KOI_DIVE_TIME);
            this.depth = progress * progress * (3 - 2 * progress);
            wantedAngle = this.diveAngle;
            turn = 0.035;
            targetSpeed = 3.2;
            tailAmplitude = 0.18;

            if (this.wakeTimer <= 0 && this.depth < 0.7) {
              this.wakeTimer = 0.3;
              emitRipple(this.x, this.y, 0.9 * (1 - this.depth));
            }
            if (progress >= 1) this.finished = true;
          }

          let angleDiff = wantedAngle - this.angle;
          while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
          while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
          this.angle += angleDiff * Math.min(1, turn * frameScale);
          this.speed += (targetSpeed - this.speed) * Math.min(1, 0.07 * frameScale);

          if (!isLeapFrame) {
            this.x += (Math.cos(this.angle) * this.speed + config.flowSpeed * 0.2) * frameScale;
            this.y += (Math.sin(this.angle) * this.speed + config.flowSpeed * 0.08) * frameScale;
          }

          if (!isLeapFrame) pushFishOutOfRock(this);
          this.x = Math.max(-60, Math.min(window.innerWidth + 60, this.x));
          this.y = Math.max(-60, Math.min(window.innerHeight + 60, this.y));

          this.spine[0].x = this.x;
          this.spine[0].y = this.y;
          const swimFrequency = this.phase === 'EAT'
            ? (this.speed > 0.5 ? 0.008 : 0.003)
            : this.swimFreq;
          this.swimPhase += swimFrequency * (this.speed * 1.2) * frameScale;
          if (this.phase === 'LEAP') this.swimphase += 0.2 * frameScale;

          for (let i = 1; i < this.numSegments; i++) {
            const previous = this.spine[i - 1];
            const current = this.spine[i];
            let segmentAngle = Math.atan2(current.y - previous.y, current.x - previous.x);
            if (isLeapFrame) {
              const segmentProgress = i / this.numSegments;
              const desiredAngle = this.angle + Math.PI +
                Math.sin(this.swimPhase - i * 0.45) * tailAmplitude * segmentProgress +
                curl * segmentProgress;
              let angleDiff = desiredAngle - segmentAngle;
              while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
              while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
              segmentAngle += angleDiff * Math.min(1, 0.35 * frameScale);
            } else {
              segmentAngle += Math.sin(this.swimPhase - i * 0.45) *
                tailAmplitude * (i / this.numSegments);
            }
            current.x = previous.x + Math.cos(segmentAngle) * this.segLength;
            current.y = previous.y + Math.sin(segmentAngle) * this.segLength;
          }
        }

        drawVeils(ctx) {
          const length = this.length;
          const pointAt = (point, angle, distance) => ({
            x: point.x + Math.cos(angle) * distance,
            y: point.y + Math.sin(angle) * distance
          });
          const flowAmount = this.phase === 'EAT' ? 0.01 : 0.3;
          const flow = Math.sin(this.swimPhase * 1.1) * flowAmount;

          const tailBase = this.spine[this.numSegments - 1];
          const tailPrevious = this.spine[this.numSegments - 2];
          const tailAngle = Math.atan2(
            tailBase.y - tailPrevious.y,
            tailBase.x - tailPrevious.x
          );
          const tip1 = pointAt(tailBase, tailAngle + 0.5 + flow * 0.5, length * 0.95);
          const tip2 = pointAt(tailBase, tailAngle - 0.5 + flow * 0.5, length * 0.9);
          const notch = pointAt(tailBase, tailAngle + flow, length * 0.6);
          const far = pointAt(tailBase, tailAngle + flow, length * 0.95);
          const tailGradient = ctx.createLinearGradient(tailBase.x, tailBase.y, far.x, far.y);
          tailGradient.addColorStop(0, 'rgba(255, 255, 255, 0.75)');
          tailGradient.addColorStop(1, 'rgba(230, 246, 255, 0)');

          ctx.fillStyle = tailGradient;
          ctx.beginPath();
          ctx.moveTo(tailBase.x, tailBase.y);
          ctx.quadraticCurveTo(
            pointAt(tailBase, tailAngle + 1.0, length * 0.55).x,
            pointAt(tailBase, tailAngle + 1.0, length * 0.55).y,
            tip1.x,
            tip1.y
          );
          ctx.quadraticCurveTo(
            pointAt(tailBase, tailAngle + 0.15 + flow, length * 0.85).x,
            pointAt(tailBase, tailAngle + 0.15 + flow, length * 0.85).y,
            notch.x,
            notch.y
          );
          ctx.quadraticCurveTo(
            pointAt(tailBase, tailAngle - 0.15 + flow, length * 0.85).x,
            pointAt(tailBase, tailAngle - 0.15 + flow, length * 0.85).y,
            tip2.x,
            tip2.y
          );
          ctx.quadraticCurveTo(
            pointAt(tailBase, tailAngle - 1.0, length * 0.55).x,
            pointAt(tailBase, tailAngle - 1.0, length * 0.55).y,
            tailBase.x,
            tailBase.y
          );
          ctx.fill();

          const finAngle = Math.atan2(
            this.spine[3].y - this.spine[1].y,
            this.spine[3].x - this.spine[1].x
          );

          // A translucent dorsal veil gives the giant fish a regal, ceremonial silhouette.
          const dorsalBase = this.spine[3];
          const dorsalWaveAmount = this.phase === 'EAT' ? 0.0005 : 0.025;
          const dorsalWave = Math.sin(this.swimPhase * 0.8 + this.detailPhase) * length * dorsalWaveAmount;
          const dorsalLeft = pointAt(dorsalBase, finAngle - Math.PI / 2, length * 0.52);
          const dorsalRight = pointAt(dorsalBase, finAngle + Math.PI / 2, length * 0.52);
          const dorsalTip = pointAt(dorsalBase, finAngle - Math.PI / 2, length * 0.72);
          dorsalTip.x += dorsalWave;
          const dorsalGradient = ctx.createLinearGradient(
            dorsalBase.x,
            dorsalBase.y,
            dorsalTip.x,
            dorsalTip.y
          );
          dorsalGradient.addColorStop(0, 'rgba(255, 255, 255, 0.58)');
          dorsalGradient.addColorStop(0.7, 'rgba(236, 247, 252, 0.24)');
          dorsalGradient.addColorStop(1, 'rgba(230, 246, 255, 0)');
          ctx.fillStyle = dorsalGradient;
          ctx.beginPath();
          ctx.moveTo(dorsalLeft.x, dorsalLeft.y);
          ctx.quadraticCurveTo(
            dorsalTip.x,
            dorsalTip.y,
            dorsalRight.x,
            dorsalRight.y
          );
          ctx.quadraticCurveTo(
            dorsalBase.x + (dorsalRight.x - dorsalBase.x) * 0.45,
            dorsalBase.y + (dorsalRight.y - dorsalBase.y) * 0.45,
            dorsalLeft.x,
            dorsalLeft.y
          );
          ctx.fill();

          [-1, 1].forEach(side => {
            const root = pointAt(
              this.spine[2],
              finAngle + side * Math.PI / 2,
              this.bodyWidths[2] * 0.7
            );
            const finPulse = this.phase === 'EAT' ? 0.008 : 0.12;
            const sweep = side * (0.75 + Math.sin(this.swimPhase * 1.3 + side) * finPulse);
            const tip = pointAt(root, finAngle + sweep, length * 0.5);
            const outer = pointAt(root, finAngle + sweep + side * 0.6, length * 0.32);
            const inner = pointAt(root, finAngle + sweep - side * 0.6, length * 0.28);
            const gradient = ctx.createLinearGradient(root.x, root.y, tip.x, tip.y);
            gradient.addColorStop(0, 'rgba(255, 255, 255, 0.6)');
            gradient.addColorStop(1, 'rgba(230, 246, 255, 0)');

            ctx.fillStyle = gradient;
            ctx.beginPath();
            ctx.moveTo(root.x, root.y);
            ctx.quadraticCurveTo(outer.x, outer.y, tip.x, tip.y);
            ctx.quadraticCurveTo(inner.x, inner.y, root.x, root.y);
            ctx.fill();
          });
        }

        drawMajestic(ctx) {
          const visibility = 1 - this.depth;
          const alpha = Math.min(1, visibility * 1.7) * this.alphaMul;
          if (alpha < 0.01) return;
          const scale = 0.72 + 0.28 * visibility;
          const cx = this.spine[4].x;
          const cy = this.spine[4].y;

          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.translate(cx, cy);
          ctx.scale(scale, scale);
          ctx.translate(-cx, -cy);
          ctx.shadowColor = `rgba(222, 247, 255, ${(0.72 * visibility).toFixed(3)})`;
          ctx.shadowBlur = 34 * visibility;

          // A broad, soft halo is visible in the wake and makes the rise feel ceremonial.
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          const halo = ctx.createRadialGradient(cx, cy, this.length * 0.25, cx, cy, this.length * 1.15);
          halo.addColorStop(0, `rgba(255, 255, 255, ${(0.24 * visibility).toFixed(3)})`);
          halo.addColorStop(0.55, `rgba(225, 247, 255, ${(0.10 * visibility).toFixed(3)})`);
          halo.addColorStop(1, 'rgba(225, 247, 255, 0)');
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(cx, cy, this.length * 1.15, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          this.drawVeils(ctx);
          this.draw(ctx);
          ctx.shadowColor = 'transparent';
          ctx.shadowBlur = 0;

          // Pearl glints and fine scale flashes catch the light as it turns.
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.fillStyle = `rgba(255, 255, 255, ${(0.48 * visibility).toFixed(3)})`;
          [1, 3, 5, 7].forEach(index => {
            const spinePoint = this.spine[index];
            ctx.beginPath();
            ctx.ellipse(
              spinePoint.x - this.bodyWidths[index] * 0.08,
              spinePoint.y - this.bodyWidths[index] * 0.12,
              this.bodyWidths[index] * 0.44,
              this.bodyWidths[index] * 0.11,
              this.angle,
              0,
              Math.PI * 2
            );
            ctx.fill();
          });

          ctx.strokeStyle = `rgba(215, 238, 248, ${(0.34 * visibility).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.8, this.length * 0.008);
          for (let index = 1; index < this.numSegments - 1; index += 2) {
            const spinePoint = this.spine[index];
            const nextPoint = this.spine[Math.min(index + 1, this.numSegments - 1)];
            const normalAngle = Math.atan2(
              nextPoint.y - spinePoint.y,
              nextPoint.x - spinePoint.x
            ) + Math.PI / 2;
            const shimmer = Math.sin(this.swimPhase * 0.9 + index) * 0.12;
            ctx.beginPath();
            ctx.arc(
              spinePoint.x + Math.cos(normalAngle) * this.bodyWidths[index] * shimmer,
              spinePoint.y + Math.sin(normalAngle) * this.bodyWidths[index] * shimmer,
              this.bodyWidths[index] * 0.48,
              normalAngle - 1.1,
              normalAngle + 1.1
            );
            ctx.stroke();
          }
          ctx.restore();

          // Gentle whisk-like reflections along the fins emphasize their elegant motion.
          ctx.save();
          ctx.globalAlpha = alpha * 0.42;
          ctx.strokeStyle = 'rgba(245, 252, 255, 0.78)';
          ctx.lineWidth = Math.max(1, this.length * 0.012);
          [-1, 1].forEach(side => {
            const finBase = this.spine[2];
            const finAngle = this.angle + side * Math.PI / 2;
            ctx.beginPath();
            ctx.moveTo(finBase.x, finBase.y);
            ctx.quadraticCurveTo(
              finBase.x + Math.cos(finAngle + side * 0.22) * this.length * 0.28,
              finBase.y + Math.sin(finAngle + side * 0.22) * this.length * 0.28,
              finBase.x + Math.cos(finAngle) * this.length * 0.48,
              finBase.y + Math.sin(finAngle) * this.length * 0.48
            );
            ctx.stroke();
          });
          ctx.restore();

          ctx.restore();
        }
      }

      function updateWhiteKoi(dt) {
        whiteKoiCooldown = Math.max(0, whiteKoiCooldown - dt);

        if (!whiteKoi) {
          leapEventTimer -= dt;
          if (leapEventTimer <= 0) {
            leapEventTimer = WHITE_KOI_LEAP_CHECK_SECONDS;
            if (whiteKoiCooldown <= 0 && Math.random() < WHITE_KOI_LEAP_CHANCE) {
              summonLeapingWhiteKoi();
            }
          }
          return;
        }

        whiteKoi.update(dt);
        if (whiteKoi.finished) {
          whiteKoi = null;
          whiteKoiCooldown = WHITE_KOI_COOLDOWN;
        }
      }

      function summonLeapingWhiteKoi() {
        if (whiteKoi) return false;
        const W = window.innerWidth, H = window.innerHeight;
        const avgLen = fishes.length
          ? fishes.reduce((s, f) => s + f.length, 0) / fishes.length
          : 55;
        const clearance = avgLen * WHITE_KOI_SIZE_MULT * 0.3;
        const bodyLength = avgLen * WHITE_KOI_SIZE_MULT;

        // Find a take-off spot and a straight flight line whose landing is on-screen and not on a rock
        let plan = null;
        for (let tries = 0; tries < 30 && !plan; tries++) {
          const tx = W * (0.2 + Math.random() * 0.6);
          const ty = H * (0.2 + Math.random() * 0.6);
          const a = Math.random() * Math.PI * 2;
          const dx = Math.cos(a), dy = Math.sin(a);
          const spawn = { x: tx - dx * LEAP_RISE_DISTANCE, y: ty - dy * LEAP_RISE_DISTANCE };
          const land = { x: tx + dx * LEAP_TRAVEL, y: ty + dy * LEAP_TRAVEL };
          const inside = p => p.x > 60 && p.x < W - 60 && p.y > 60 && p.y < H - 60;
          if (!inside(spawn) || !inside(land)) continue;
          if (!isBodyClear(tx, ty, dx, dy, bodyLength, clearance) ||
              !isBodyClear(land.x, land.y, dx, dy, bodyLength, clearance)) continue;
          plan = { spawn, target: { x: tx, y: ty } };
        }
        if (!plan) return false;

        whiteKoi = new WhiteKoi(plan.spawn, plan.target);
        whiteKoi.isLeapEvent = true;
        emitRipple(plan.spawn.x, plan.spawn.y, 1.0);
        return true;
      }

      // --------------------------------------------------------------------
      // EVENT: SUNSET DRIFT + FIREFLIES
      // --------------------------------------------------------------------
      const DUSK_FADE_IN = 14;
      const DUSK_HOLD = 45;
      const DUSK_FADE_OUT = 14;
      const DUSK_COOLDOWN_MIN = 420;
      const DUSK_COOLDOWN_MAX = 600;
      const DUSK_FISH_SLOWDOWN = 0.18;     // koi lose up to 18% speed at full dusk
      const FIREFLY_MAX = 14;
      const FIREFLY_AVOID_RADIUS = 170;    // px

      let duskPhase = 'IDLE';              // IDLE, FADE_IN, HOLD, FADE_OUT
      let duskTimer = 0;
      let duskCooldown = randomDuskCooldown();
      let duskLevel = 0;                   // 0 = normal, 1 = full sunset/twilight
      let activeVisitors = [];

      const duskBase = new THREE.Color();
      const duskDeep = new THREE.Color();
      const duskSky = new THREE.Color();
      const SUNSET_SKY = new THREE.Color('#ff9466');

      const duskSmooth = v => v * v * (3 - 2 * v);
      const clamp01 = v => Math.max(0, Math.min(1, v));

      function randomDuskCooldown() {
        return DUSK_COOLDOWN_MIN + Math.random() * (DUSK_COOLDOWN_MAX - DUSK_COOLDOWN_MIN);
      }

      function getAtmosphereDuskLevel() {
        return config.theme === 'twilight' ? 1 : duskLevel;
      }

      function startDusk() {
        if (duskPhase !== 'IDLE') return false;
        if (config.theme === 'night' || config.theme === 'twilight') return false;
        duskPhase = 'FADE_IN';
        duskTimer = 0;
        return true;
      }

      function updateDusk(dt) {
        if (duskPhase === 'IDLE') {
          duskCooldown -= dt;
          if (duskCooldown <= 0) {
            if (!startDusk()) duskCooldown = randomDuskCooldown();
          }
        } else {
          duskTimer += dt;
          if (duskPhase === 'FADE_IN') {
            duskLevel = duskSmooth(clamp01(duskTimer / DUSK_FADE_IN));
            if (duskTimer >= DUSK_FADE_IN) { duskPhase = 'HOLD'; duskTimer = 0; }
          } else if (duskPhase === 'HOLD') {
            duskLevel = 1;
            if (duskTimer >= DUSK_HOLD) { duskPhase = 'FADE_OUT'; duskTimer = 0; }
          } else if (duskPhase === 'FADE_OUT') {
            duskLevel = 1 - duskSmooth(clamp01(duskTimer / DUSK_FADE_OUT));
            if (duskTimer >= DUSK_FADE_OUT) {
              duskPhase = 'IDLE';
              duskLevel = 0;
              duskCooldown = randomDuskCooldown();
            }
          }
        }
        applyDuskAtmosphere();
      }

      // Blends the selected theme toward twilight. Sky goes sunset-orange first, then pink.
      function applyDuskAtmosphere() {
        const t = themes[config.theme];
        const k = (config.theme === 'night' || config.theme === 'twilight') ? 0 : duskLevel;
        waterUniforms.uWaterBase.value = duskBase.copy(t.waterBase).lerp(themes.twilight.waterBase, k);
        waterUniforms.uWaterDeep.value = duskDeep.copy(t.waterDeep).lerp(themes.twilight.waterDeep, k);
        waterUniforms.uSkyColor.value = duskSky.copy(t.skyColor)
          .lerp(SUNSET_SKY, duskSmooth(clamp01(k / 0.6)))
          .lerp(themes.twilight.skyColor, duskSmooth(clamp01((k - 0.6) / 0.4)) * 0.8);
      }

      function drawDuskWash(ctx, w, h) {
        const level = getAtmosphereDuskLevel();
        if (level < 0.01) return;
        const g = ctx.createLinearGradient(0, h, 0, 0);
        g.addColorStop(0, `rgba(255, 110, 60, ${(0.10 * level).toFixed(3)})`);
        g.addColorStop(1, `rgba(70, 30, 110, ${(0.10 * level).toFixed(3)})`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }

      // ---- Fireflies ----
      class Firefly {
        constructor() {
          this.on = false;
          this.alpha = 0;
          this.x = 0; this.y = 0; this.vx = 0; this.vy = 0;
          this.heading = 0; this.turn = 0;
          this.cruise = 18 + Math.random() * 16;
          this.phase = Math.random() * Math.PI * 2;
          this.blinkRate = 1.4 + Math.random() * 1.2;
        }

        spawn() {
          this.on = true;
          this.x = 60 + Math.random() * (window.innerWidth - 120);
          this.y = 60 + Math.random() * (window.innerHeight - 120);
          this.heading = Math.random() * Math.PI * 2;
          this.vx = Math.cos(this.heading) * this.cruise;
          this.vy = Math.sin(this.heading) * this.cruise;
        }

        update(dt, points) {
          this.alpha += ((this.on ? 1 : 0) - this.alpha) * Math.min(1, dt * 1.2);
          if (this.alpha < 0.01 && !this.on) return;

          // lazy wandering
          this.turn += (Math.random() - 0.5) * 6 * dt;
          this.turn = Math.max(-1.2, Math.min(1.2, this.turn));
          this.heading += this.turn * dt;
          const desiredX = Math.cos(this.heading) * this.cruise;
          const desiredY = Math.sin(this.heading) * this.cruise;
          const follow = Math.min(1, dt * 1.5);
          this.vx += (desiredX - this.vx) * follow;
          this.vy += (desiredY - this.vy) * follow;

          // flee from hands / pointer
          let fx = 0, fy = 0, scared = false;
          for (const p of points) {
            const dx = this.x - p.x, dy = this.y - p.y;
            const d = Math.hypot(dx, dy);
            if (d >= FIREFLY_AVOID_RADIUS) continue;
            const push = Math.pow(1 - d / FIREFLY_AVOID_RADIUS, 2);
            const inv = d > 0.001 ? 1 / d : 0;
            fx += (d > 0.001 ? dx * inv : Math.cos(this.heading)) * push;
            fy += (d > 0.001 ? dy * inv : Math.sin(this.heading)) * push;
            scared = true;
          }
          this.vx += fx * 520 * dt;
          this.vy += fy * 520 * dt;

          // soft screen edges
          const m = 40, W = window.innerWidth, H = window.innerHeight;
          let walled = false;
          if (this.x < m) { this.vx += 140 * dt; walled = true; }
          if (this.x > W - m) { this.vx -= 140 * dt; walled = true; }
          if (this.y < m) { this.vy += 140 * dt; walled = true; }
          if (this.y > H - m) { this.vy -= 140 * dt; walled = true; }

          const speed = Math.hypot(this.vx, this.vy);
          const cap = scared ? 190 : 60;
          if (speed > cap) { this.vx *= cap / speed; this.vy *= cap / speed; }

          // when scared or pushed off a wall, keep heading along the escape direction
          if (scared || walled) this.heading = Math.atan2(this.vy, this.vx);

          this.x += this.vx * dt;
          this.y += this.vy * dt;
        }

        draw(ctx, t) {
          if (this.alpha < 0.01) return;
          const blink = 0.25 + 0.75 * Math.pow(Math.max(0, Math.sin(t * this.blinkRate + this.phase)), 3);
          const a = this.alpha * blink;
          const lift = 16 + Math.sin(t * 1.3 + this.phase) * 4;   // hovers above the water
          const gy = this.y - lift;

          // faint reflection on the water
          let g = ctx.createRadialGradient(this.x, this.y + 4, 0, this.x, this.y + 4, 10);
          g.addColorStop(0, `rgba(210, 255, 130, ${(a * 0.22).toFixed(3)})`);
          g.addColorStop(1, 'rgba(210, 255, 130, 0)');
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(this.x, this.y + 4, 10, 0, Math.PI * 2); ctx.fill();

          // glow
          g = ctx.createRadialGradient(this.x, gy, 0, this.x, gy, 18);
          g.addColorStop(0, `rgba(235, 255, 150, ${(a * 0.85).toFixed(3)})`);
          g.addColorStop(0.35, `rgba(200, 255, 110, ${(a * 0.3).toFixed(3)})`);
          g.addColorStop(1, 'rgba(200, 255, 110, 0)');
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(this.x, gy, 18, 0, Math.PI * 2); ctx.fill();

          // bright core
          ctx.fillStyle = `rgba(255, 255, 220, ${Math.min(1, a * 1.2).toFixed(3)})`;
          ctx.beginPath(); ctx.arc(this.x, gy, 1.6, 0, Math.PI * 2); ctx.fill();
        }
      }

      const fireflies = Array.from({ length: FIREFLY_MAX }, () => new Firefly());

      function updateFireflies(dt) {
        // avoidance points: every hand landmark spot, or the pointer
        const points = [];
        activeVisitors.forEach(v => {
          if (!v.active) return;
          getVisitorFishSpots(v).forEach(p => points.push(p));
        });

        // how many should be alive right now (ramps up with dusk)
        const level = getAtmosphereDuskLevel();
        const target = Math.round(FIREFLY_MAX * duskSmooth(clamp01((level - 0.3) / 0.6)));
        let live = fireflies.filter(f => f.on).length;
        for (const f of fireflies) {
          if (live < target && !f.on && f.alpha < 0.05) { f.spawn(); live++; }
          else if (live > target && f.on) { f.on = false; live--; }
        }

        fireflies.forEach(f => f.update(dt, points));
      }

      function drawFireflies(ctx) {
        const t = performance.now() / 1000;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        fireflies.forEach(f => f.draw(ctx, t));
        ctx.restore();
      }

        function assignVisitorTargets() {
        fishes.forEach(fish => { fish.visitorTarget = null; });
        rocks.forEach(rock => { rock.occupied = false; });
        if (foodPellets.some(food => !food.eaten) || idleVisitors.length === 0) return;

        // A still visitor standing on a rock: koi circle its edge instead
        idleVisitors.forEach(visitor => {
          visitor.rock = rockAt(visitor.x, visitor.y);
          if (visitor.rock) visitor.rock.occupied = true;
        });

        const approachRadius = 480;
        const pairs = [];
        idleVisitors.forEach(visitor => {
          fishes.forEach(fish => {
            const distance = Math.hypot(visitor.x - fish.x, visitor.y - fish.y);
            if (distance <= approachRadius) {
              pairs.push({ fish, visitor, distance });
            }
          });
        });
        pairs.sort((a, b) => a.distance - b.distance);

        const assignedFish = new Set();
        const assignmentsPerVisitor = new Map();
        pairs.forEach(({ fish, visitor }) => {
          if (assignedFish.has(fish)) return;
          const assignedCount = assignmentsPerVisitor.get(visitor.id) ?? 0;

          if (visitor.rock) {
            fish.visitorTarget = ringSpotAroundRock(visitor.rock, assignedCount);
          } else {
            fish.visitorTarget = ringSpotAroundVisitor(visitor, assignedCount);
          }
          assignmentsPerVisitor.set(visitor.id, assignedCount + 1);
          assignedFish.add(fish);
        });
      }

      // --------------------------------------------------------------------
      // 7. UNDERWATER SCENE & CAUSTICS RENDERER
      // --------------------------------------------------------------------
      let pebbles = [];
      let decorationViewportWidth = window.innerWidth;
      let decorationViewportHeight = window.innerHeight;
      let decorationDpr = dpr;

      function generatePebbles() {
        pebbles = [];
        const theme = themes[config.theme];
        for (let i = 0; i < 190; i++) {
          const colorIndex = Math.floor(Math.random() * theme.pebbles.length);
          pebbles.push({
            x: Math.random() * uwCanvas.width,
            y: Math.random() * uwCanvas.height,
            rx: (7 + Math.random() * 15) * dpr,
            ry: (5 + Math.random() * 11) * dpr,
            angle: Math.random() * Math.PI,
            colorIndex,
            color: theme.pebbles[colorIndex]
          });
        }
      }

      function recolorPebbles() {
        const palette = themes[config.theme].pebbles;
        pebbles.forEach(pebble => {
          pebble.color = palette[pebble.colorIndex % palette.length];
        });
      }

      function resizeDecorations(oldWidth, oldHeight, oldDpr, width, height, newDpr) {
        const scaleX = width / oldWidth;
        const scaleY = height / oldHeight;
        const scaleDpr = newDpr / oldDpr;

        lilyPads.forEach(pad => {
          pad.homeX = Math.min(Math.max(pad.homeX * scaleX, pad.radius), Math.max(pad.radius, width - pad.radius));
          pad.homeY = Math.min(Math.max(pad.homeY * scaleY, pad.radius), Math.max(pad.radius, height - pad.radius));
          pad.x = pad.homeX;
          pad.y = pad.homeY;
          pad.ox = pad.oy = pad.vx = pad.vy = 0;
          pad.hvx = pad.hvy = pad.spin = 0;
        });

        pebbles.forEach(pebble => {
          pebble.x *= scaleX * scaleDpr;
          pebble.y *= scaleY * scaleDpr;
          pebble.rx *= scaleDpr;
          pebble.ry *= scaleDpr;
        });
      }

      function drawFallbackHandSilhouette(ctx, x, y, offsetX, offsetY) {
        ctx.beginPath();
        ctx.ellipse(x + offsetX, y + offsetY, 20, 25, 0, 0, Math.PI * 2);
        ctx.fill();
        for (let finger = 0; finger < 4; finger++) {
          const fingerX = x + offsetX - 13 + finger * 9;
          const fingerY = y + offsetY - 38 + Math.abs(1.5 - finger) * 2;
          ctx.beginPath();
          ctx.roundRect(fingerX - 3.5, fingerY, 7, 24, 3.5);
          ctx.fill();
        }
        ctx.beginPath();
        ctx.roundRect(x + offsetX + 13, y + offsetY - 12, 9, 24, 4.5);
        ctx.fill();
      }

      const HAND_CHAINS = [
        { ids: [1, 2, 3, 4], w: 0.26 },
        { ids: [5, 6, 7, 8], w: 0.20 },
        { ids: [9, 10, 11, 12], w: 0.20 },
        { ids: [13, 14, 15, 16], w: 0.19 },
        { ids: [17, 18, 19, 20], w: 0.17 }
      ];
      const PALM_RING = [0, 1, 5, 9, 13, 17];

      // Opaque glove silhouette: palm + tapered rounded fingers + wrist.
      function traceGloveSilhouette(ctx, lm, ox, oy, color) {
        const W = window.innerWidth, H = window.innerHeight;
        const P = i => ({ x: lm[i].x * W + ox, y: lm[i].y * H + oy });
        const palm = Math.max(20, Math.hypot((lm[0].x - lm[9].x) * W, (lm[0].y - lm[9].y) * H));

        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // palm: closed curve through midpoints, so there are no sharp corners
        const ring = PALM_RING.map(P);
        ctx.beginPath();
        ring.forEach((p, k) => {
          const next = ring[(k + 1) % ring.length];
          const mx = (p.x + next.x) / 2, my = (p.y + next.y) / 2;
          if (k === 0) {
            const prev = ring[ring.length - 1];
            ctx.moveTo((prev.x + p.x) / 2, (prev.y + p.y) / 2);
          }
          ctx.quadraticCurveTo(p.x, p.y, mx, my);
        });
        ctx.closePath();
        ctx.fill();
        ctx.lineWidth = palm * 0.32;
        ctx.stroke();

        // fingers: one continuous smooth stroke each
        HAND_CHAINS.forEach(({ ids, w }) => {
          const pts = ids.map(P);
          ctx.lineWidth = palm * w * 0.95;
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let k = 1; k < pts.length - 1; k++) {
            const mx = (pts[k].x + pts[k + 1].x) / 2;
            const my = (pts[k].y + pts[k + 1].y) / 2;
            ctx.quadraticCurveTo(pts[k].x, pts[k].y, mx, my);
          }
          const last = pts[pts.length - 1];
          ctx.lineTo(last.x, last.y);
          ctx.stroke();
        });

        // wrist
        const w0 = P(0), w9 = P(9);
        const dx = w0.x - w9.x, dy = w0.y - w9.y, len = Math.hypot(dx, dy) || 1;
        ctx.lineWidth = palm * 0.5;
        ctx.beginPath();
        ctx.moveTo(w0.x, w0.y);
        ctx.lineTo(w0.x + dx / len * palm * 0.9, w0.y + dy / len * palm * 0.9);
        ctx.stroke();
      }

      function compositeHandLayer(ctx, alpha, blurCssPx) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = alpha;
        if (typeof ctx.filter === 'string') ctx.filter = `blur(${blurCssPx * dpr}px)`;
        ctx.drawImage(handShadowCanvas, 0, 0);
        ctx.restore();
      }

      function renderHandShadowsOnPondFloor(ctx, visitors) {
        if (!visitors || visitors.length === 0) return;
        if (handShadowCanvas.width !== uwCanvas.width || handShadowCanvas.height !== uwCanvas.height) {
          handShadowCanvas.width = uwCanvas.width;
          handShadowCanvas.height = uwCanvas.height;
        }

        visitors.forEach(visitor => {
          if (!visitor.active) return;
          if (visitor.source === 'ld2450') {
            handShadowCtx.setTransform(1, 0, 0, 1, 0, 0);
            handShadowCtx.clearRect(0, 0, handShadowCanvas.width, handShadowCanvas.height);
            handShadowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            handShadowCtx.fillStyle = '#000000';
            handShadowCtx.beginPath();
            handShadowCtx.ellipse(visitor.x, visitor.y, 12, 5, 0, 0, Math.PI * 2);
            handShadowCtx.fill();
            compositeHandLayer(ctx, 0.72, 1.5);
            return;
          }
          const dip = handVisualStates.get(visitor.id)?.dip ?? (visitor.dipped ? 1 : 0);
          const h = 1 - dip;                          // 1 = hovering, 0 = in the water
          const ox = 4 + 22 * h, oy = 5 + 28 * h;     // hovering shadow sits further away
          const hasLm = visitor.landmarks?.length >= 21 &&
            visitor.landmarks.every(l => Number.isFinite(l.x) && Number.isFinite(l.y));

          // 1. shadow: soft + faint in the air, tight + dark in the water
          handShadowCtx.setTransform(1, 0, 0, 1, 0, 0);
          handShadowCtx.clearRect(0, 0, handShadowCanvas.width, handShadowCanvas.height);
          handShadowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          if (hasLm) traceGloveSilhouette(handShadowCtx, visitor.landmarks, ox, oy, '#020a10');
          else {
            handShadowCtx.fillStyle = '#020a10';
            drawFallbackHandSilhouette(handShadowCtx, visitor.x, visitor.y, ox, oy);
          }
          compositeHandLayer(ctx, 0.26 + 0.34 * dip, 3 + 9 * h);

          // 2. submerged hand: dark shadow, only while dipped
          if (hasLm && dip > 0.05) {
            handShadowCtx.setTransform(1, 0, 0, 1, 0, 0);
            handShadowCtx.clearRect(0, 0, handShadowCanvas.width, handShadowCanvas.height);
            handShadowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            traceGloveSilhouette(handShadowCtx, visitor.landmarks, 0, 0, '#000000');
            compositeHandLayer(ctx, 0.5 * dip, 2.5);
          }
        });
      }

      function renderUnderwaterScene(dt, visitors) {
        // Clear & Draw Pebble Bed Background
        uwCtx.clearRect(0, 0, uwCanvas.width, uwCanvas.height);

        // pebbles.forEach(p => {
        //   uwCtx.save();
        //   uwCtx.translate(p.x, p.y);
        //   uwCtx.rotate(p.angle);
        //   uwCtx.fillStyle = p.color;
        //   uwCtx.beginPath();
        //   uwCtx.ellipse(0, 0, p.rx, p.ry, 0, 0, Math.PI * 2);
        //   uwCtx.fill();
        //   uwCtx.restore();
        // });

        // Render Fish Underwater
        renderHandShadowsOnPondFloor(uwCtx, visitors);
        uwCtx.save();
        uwCtx.scale(dpr, dpr);
        fishes.forEach(fish => {
        fish.update(dt);
        if (fish.isUnderwaterVisible()) fish.draw(uwCtx);
        });

        // Render Floating Pellets & Petals
        foodPellets.forEach(f => {
          if (f.eaten) return;
          uwCtx.fillStyle = '#d97706';
          uwCtx.beginPath();
          uwCtx.arc(f.x, f.y, f.size, 0, Math.PI * 2);
          uwCtx.fill();
        });

        if (whiteKoi && whiteKoi.isUnderwaterVisible()) whiteKoi.drawMajestic(uwCtx);

        uwCtx.restore();

        // Flag Three.js texture for WebGL update
        uwTexture.needsUpdate = true;
      }

      function drawAirborneKoi(ctx) {
        fishes.forEach(fish => {
          if (!fish.isAirborne()) return;
          const p = fish.jumpProgress();
          const arc = Math.sin(p * Math.PI);
          const lift = arc * fish.jump.height;
          const pitch = Math.abs(1 - 2 * p);               // 1 = steep (takeoff/landing), 0 = level (apex)
          const grow = 1 + arc * 0.4;                      // closer to the "camera"
          const squash = 1 - 0.3 * pitch;                  // foreshortened along its heading when pitched
          const fade = Math.min(1, arc * 5);               // crossfade with the underwater copy
          const cx = fish.spine[4].x, cy = fish.spine[4].y;

          // Shadow: follows the curled body, drifts away and softens as the koi rises
          ctx.save();
          ctx.globalAlpha = (0.32 - 0.14 * arc) * fade;
          ctx.strokeStyle = '#020a10';
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          const sx = 6 + lift * 0.45, sy = 8 + lift * 0.65;
          for (let i = 0; i < fish.numSegments - 1; i++) {
            const a = fish.spine[i], b = fish.spine[i + 1];
            ctx.lineWidth = fish.bodyWidths[i] * (1.5 - 0.3 * arc);
            ctx.beginPath();
            ctx.moveTo(a.x + sx, a.y + sy);
            ctx.lineTo(b.x + sx, b.y + sy);
            ctx.stroke();
          }
          ctx.restore();

          // Koi: lifted, scaled, foreshortened
          ctx.save();
          ctx.globalAlpha = fade;
          ctx.translate(cx, cy - lift);
          ctx.rotate(fish.angle);
          ctx.scale(grow * squash, grow);
          ctx.rotate(-fish.angle);
          ctx.translate(-cx, -cy);
          fish.draw(ctx);

          // Wet glints along the back
          ctx.fillStyle = `rgba(255, 255, 255, ${(0.5 * arc).toFixed(3)})`;
          [1, 3, 5].forEach(idx => {
            const s = fish.spine[idx];
            ctx.beginPath();
            ctx.ellipse(s.x - 2, s.y - 2, fish.bodyWidths[idx] * 0.55, fish.bodyWidths[idx] * 0.16,
              fish.angle, 0, Math.PI * 2);
            ctx.fill();
          });
          ctx.restore();
        });
      }

      function drawAirborneWhiteKoi(ctx) {
        const k = whiteKoi;
        if (!k || !k.isLeaping()) return;
        const p = k.leapProgress();
        const arc = Math.sin(p * Math.PI);
        const lift = arc * k.leapHeight;
        const pitch = Math.abs(1 - 2 * p);
        const grow = 1 + arc * 0.35;
        const squash = 1 - 0.25 * pitch;
        const fade = Math.min(1, arc * 5);
        const cx = k.spine[4].x, cy = k.spine[4].y;

        // shadow drifts away and softens as the koi rises
        ctx.save();
        ctx.globalAlpha = (0.3 - 0.12 * arc) * fade;
        ctx.strokeStyle = '#020a10';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const sx = 8 + lift * 0.45, sy = 10 + lift * 0.65;
        for (let i = 0; i < k.numSegments - 1; i++) {
          const a = k.spine[i], b = k.spine[i + 1];
          ctx.lineWidth = k.bodyWidths[i] * (1.5 - 0.3 * arc);
          ctx.beginPath();
          ctx.moveTo(a.x + sx, a.y + sy);
          ctx.lineTo(b.x + sx, b.y + sy);
          ctx.stroke();
        }
        ctx.restore();

        // the koi itself: lifted, enlarged, foreshortened
        ctx.save();
        ctx.translate(cx, cy - lift);
        ctx.rotate(k.angle);
        ctx.scale(grow * squash, grow);
        ctx.rotate(-k.angle);
        ctx.translate(-cx, -cy);
        k.alphaMul = fade;
        k.drawMajestic(ctx);
        k.alphaMul = 1;
        ctx.restore();
      }

      function renderForegroundScene(dt, visitors = []) {
        const width = window.innerWidth;
        const height = window.innerHeight;
        const t = performance.now() / 1000;
        foregroundCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        foregroundCtx.clearRect(0, 0, width, height);
        drawRocks(foregroundCtx, t);

        if (config.enableLilies) {
          lilyPads.forEach(pad => drawLilyPad(foregroundCtx, pad, t));
        }

        frogs.forEach(frog => {
          const prevState = frog.state;
          const push = getWaterPush(frog.x, frog.y);
          frog.applyWaterPush(push.ax, push.ay, dt);
          frog.update(dt, width, height, lilyPads, config.enableLilies, waterDepthAt, rocks);

          // The pad reacts to the frog's weight, landing and jump-off
          const pad = frog.targetPad;
          if (pad) {
            if (frog.state === 'perching') pad.load = 1;
            if (prevState === 'hoppingToPad' && frog.state === 'perching') {
              pad.bounceV -= 3.2;
              pad.vx += Math.cos(frog.angle) * 35;
              pad.vy += Math.sin(frog.angle) * 35;
            }
            if (prevState === 'perching' && frog.state === 'hoppingToWater') {
              pad.bounceV -= 2.2;
              pad.vx -= Math.cos(frog.angle) * 45;
              pad.vy -= Math.sin(frog.angle) * 45;
            }
          }

          frog.consumeWaterRippleEvents().forEach(ripple => {
            emitRipple(ripple.x, ripple.y, ripple.intensity ?? 0.18);
          });
          frog.consumeSplashEvents().forEach(splash => {
            emitSplash([{ x: splash.x, y: splash.y }], 1800, 0, 0, splash.power);
            playWaterSound('splash', 0.3);
          });
          frog.draw(foregroundCtx);
        });

        drawAirborneKoi(foregroundCtx);
        drawAirborneWhiteKoi(foregroundCtx);

        // water droplets flung off the hand
        droplets.forEach(d => {
          foregroundCtx.fillStyle = 'rgba(2, 10, 16, 0.18)';          // shadow on the water
          foregroundCtx.beginPath();
          foregroundCtx.ellipse(d.x + 4, d.y + 5, d.r, d.r * 0.6, 0, 0, Math.PI * 2);
          foregroundCtx.fill();
          foregroundCtx.fillStyle = 'rgba(225, 245, 255, 0.85)';      // droplet
          foregroundCtx.beginPath();
          foregroundCtx.arc(d.x, d.y - d.h, d.r, 0, Math.PI * 2);
          foregroundCtx.fill();
          foregroundCtx.fillStyle = 'rgba(255, 255, 255, 0.9)';       // highlight
          foregroundCtx.beginPath();
          foregroundCtx.arc(d.x - d.r * 0.3, d.y - d.h - d.r * 0.3, d.r * 0.35, 0, Math.PI * 2);
          foregroundCtx.fill();
        });

        drawDuskWash(foregroundCtx, width, height);
        drawFireflies(foregroundCtx);
      }

      // --------------------------------------------------------------------
      // 8. PROCEDURAL WEB AUDIO SYNTHESIZER
      // --------------------------------------------------------------------
      let audioCtx = null;
      function initAudio() {
        if (!audioCtx) {
          const AudioContext = window.AudioContext || window.webkitAudioContext;
          audioCtx = new AudioContext();
        }
        if (audioCtx.state === 'suspended') audioCtx.resume();
      }

      function playWaterSound(type, volume = 0.3) {
        if (!config.soundEnabled || !audioCtx) return;

        try {
          const now = audioCtx.currentTime;
          if (type === 'plop' || type === 'nibble') {
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();

            const startFreq = type === 'nibble' ? 650 + Math.random() * 300 : 320 + Math.random() * 140;
            osc.type = 'sine';
            osc.frequency.setValueAtTime(startFreq, now);
            osc.frequency.exponentialRampToValueAtTime(startFreq + 220, now + 0.12);

            gain.gain.setValueAtTime(volume, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start(now);
            osc.stop(now + 0.13);
          } else if (type === 'splash') {
            const bufferSize = audioCtx.sampleRate * 0.18;
            const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
            const data = buffer.getChannelData(0);
            for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;

            const noise = audioCtx.createBufferSource();
            noise.buffer = buffer;

            const filter = audioCtx.createBiquadFilter();
            filter.type = 'bandpass';
            filter.frequency.value = 850;

            const gain = audioCtx.createGain();
            gain.gain.setValueAtTime(volume * 0.6, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

            noise.connect(filter);
            filter.connect(gain);
            gain.connect(audioCtx.destination);
            noise.start(now);
          }
        } catch (e) {
          console.warn("Audio play prevented", e);
        }
      }

      // --------------------------------------------------------------------
      // 9. MAIN WEBGL RENDERING LOOP
      // --------------------------------------------------------------------
      let lastTime = performance.now();

      function animate() {
        requestAnimationFrame(animate);   // moved to the top so one bad frame can't kill the loop

        try {
          const now = performance.now();
          const dt = Math.min(0.1, (now - lastTime) / 1000);
          lastTime = now;

          const inputState = input.update();
          const visitorInputs = inputState.visitors ?? [];
          activeVisitors = visitorInputs;
          updateVisitorIdleDetection(visitorInputs, dt);
          assignVisitorTargets();
          visitorInputs.forEach(visitor => {
            handleVisitorMove(visitor, dt);
            if (visitor.action) handlePointerAction(visitor.x, visitor.y);
          });
          updateHandVisuals(visitorInputs, dt);
          updateRipples(dt);
          updateLilyPads(dt);
          updateRocks(dt);
          updateKoiJumps(dt);
          updateWhiteKoi(dt);
          updateDusk(dt);
          updateFireflies(dt);
          renderUnderwaterScene(dt, visitorInputs);
          renderForegroundScene(dt, visitorInputs);
          renderRockReflection();

          waterUniforms.uTime.value += dt;
          renderer.render(scene, camera);
        } catch (error) {
          console.error('[pond] frame error:', error);
        }
      }

      // --------------------------------------------------------------------
      // 10. UI & EVENT CONTROLS
      // --------------------------------------------------------------------
      let uiController = null;
      function setupUI(uiDocument = document) {
        uiController?.abort();
        uiController = new uiDocument.defaultView.AbortController();
        const { signal } = uiController;

        // Theme switching
        const themeButtons = [...uiDocument.querySelectorAll('#themeButtons button')];
        themeButtons.forEach(btn => {
          btn.addEventListener('click', (e) => {
            themeButtons.forEach(b => b.classList.remove('active'));
            const b = e.currentTarget;
            b.classList.add('active');
            config.theme = b.dataset.theme;

            const t = themes[config.theme];
            waterUniforms.uWaterBase.value = t.waterBase;
            waterUniforms.uWaterDeep.value = t.waterDeep;
            waterUniforms.uSkyColor.value = t.skyColor;
            recolorPebbles();
          }, { signal });
        });

        // Mode toggles
        const modeButtons = [
          { element: uiDocument.getElementById('btnModeRipple'), mode: 'ripple' },
          { element: uiDocument.getElementById('btnModeFood'), mode: 'food' }
        ];
        modeButtons.forEach(item => {
          item.element.addEventListener('click', () => {
            modeButtons.forEach(button => button.element.classList.remove('active'));
            item.element.classList.add('active');
            config.interactionMode = item.mode;
          }, { signal });
        });


        // Sliders
        const flowSlider = uiDocument.getElementById('flowSpeedSlider');
        const flowSpeedValue = uiDocument.getElementById('flowSpeedVal');
        flowSlider.addEventListener('input', (e) => {
          config.flowSpeed = parseFloat(e.target.value);
          waterUniforms.uFlowSpeed.value = config.flowSpeed;
          flowSpeedValue.textContent = config.flowSpeed.toFixed(2) + 'x';
        }, { signal });

        const reflectSlider = uiDocument.getElementById('reflectionSlider');
        const reflectionValue = uiDocument.getElementById('reflectionVal');
        reflectSlider.addEventListener('input', (e) => {
          config.reflectionIntensity = parseFloat(e.target.value);
          waterUniforms.uReflectionIntensity.value = config.reflectionIntensity;
          reflectionValue.textContent = config.reflectionIntensity.toFixed(1) + 'x';
        }, { signal });

        const fishSlider = uiDocument.getElementById('fishCountSlider');
        const fishCountValue = uiDocument.getElementById('fishCountVal');
        fishSlider.addEventListener('input', (e) => {
          config.fishCount = parseInt(e.target.value);
          fishCountValue.textContent = config.fishCount;
          syncFishCount();
        }, { signal });

        const forceSlider = uiDocument.getElementById('rippleForceSlider');
        const rippleForceValue = uiDocument.getElementById('rippleForceVal');
        forceSlider.addEventListener('input', (e) => {
          config.rippleForceMultiplier = parseFloat(e.target.value);
          rippleForceValue.textContent = config.rippleForceMultiplier.toFixed(1) + 'x';
        }, { signal });

        // Checkboxes
        uiDocument.getElementById('chkLilies').addEventListener('change', (e) => {
          const enabled = e.target.checked;

          if (!enabled) {
            frogs.forEach(frog => frog.disableLilyPads());
          }

          config.enableLilies = enabled;
        }, { signal });

        // Settings Drawer
        const drawer = uiDocument.getElementById('settingsDrawer');
        uiDocument.getElementById('menuToggleBtn').addEventListener('click', () => drawer.classList.add('is-open'), { signal });
        uiDocument.getElementById('closeSettingsBtn').addEventListener('click', () => drawer.classList.remove('is-open'), { signal });

        // Sound Toggle
        const soundBtn = uiDocument.getElementById('soundToggleBtn');
        const soundIcon = uiDocument.getElementById('soundIcon');
        soundBtn.addEventListener('click', () => {
          config.soundEnabled = !config.soundEnabled;
          if (config.soundEnabled) {
            initAudio();
            soundBtn.classList.add('active');
            soundIcon.className = 'fa-solid fa-volume-high text-sm text-cyan-300';
          } else {
            soundBtn.classList.remove('active');
            soundIcon.className = 'fa-solid fa-volume-xmark text-sm';
          }
        }, { signal });

        uiDocument.addEventListener('keydown', (e) => {
          if (e.key === 't' || e.key === 'T') startDusk();   // manual sunset trigger for testing
        }, { signal });

        // Window Resizing
        window.addEventListener('resize', () => {
          const previousWidth = decorationViewportWidth;
          const previousHeight = decorationViewportHeight;
          const previousDpr = decorationDpr;
          const w = window.innerWidth;
          const h = window.innerHeight;
          const newDpr = Math.min(window.devicePixelRatio || 1, 2);

          dpr = newDpr;
          renderer.setPixelRatio(newDpr);
          renderer.setSize(w, h);

          uwCanvas.width = Math.floor(w * newDpr);
          uwCanvas.height = Math.floor(h * newDpr);
          foregroundCanvas.width = Math.floor(w * newDpr);
          foregroundCanvas.height = Math.floor(h * newDpr);
          rockCanvas.width = Math.floor(w * newDpr);
          rockCanvas.height = Math.floor(h * newDpr);
          rockReflDirty = true;

          waterUniforms.uResolution.value.set(w, h);
          resizeDecorations(previousWidth, previousHeight, previousDpr, w, h, newDpr);
          layoutRocks();
          decorationViewportWidth = w;
          decorationViewportHeight = h;
          decorationDpr = newDpr;
        }, { signal });
      }

      // Initialize Everything
      generatePebbles();
      initRocks();      // must run before initLilyPads so pads avoid the stones
      initLilyPads();
      syncFishCount();

      window.addEventListener('keydown', e => {
        if (e.key === 'l' || e.key === 'L') summonLeapingWhiteKoi();
      });
      // Kick off WebGL Render Loop
      animate();
      return setupUI;
}
