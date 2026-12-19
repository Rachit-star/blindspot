import { useEffect, useRef } from "react";

const VERT = `
  attribute vec2 a_pos;
  void main() {
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

const FRAG = `
  precision highp float;
  uniform vec2 u_res;
  uniform float u_time;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 6; i++) {
      v += a * noise(p);
      p = rot * p * 2.03;
      a *= 0.5;
    }
    return v;
  }

  // Sharp ridged turbulence for crisp ink-in-water veins
  float ridgeFbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
    for (int i = 0; i < 5; i++) {
      float n = 1.0 - abs(noise(p) * 2.0 - 1.0);
      v += a * n * n;
      p = rot * p * 2.1;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec2 uv = (gl_FragCoord.xy - 0.5 * u_res.xy) / min(u_res.x, u_res.y);
    vec2 p = uv * 1.45;
    float t = u_time * 0.045;

    // 3-stage fluid domain warp
    vec2 q = vec2(
      fbm(p + vec2(0.0, t)),
      fbm(p + vec2(5.2, -t * 0.7))
    );
    vec2 r = vec2(
      fbm(p + 3.2 * q + vec2(1.7, 9.2) + 0.14 * t),
      fbm(p + 3.2 * q + vec2(8.3, 2.8) - 0.11 * t)
    );

    float baseF = fbm(p + 3.6 * r);
    float veins = ridgeFbm(p * 1.9 + 3.8 * r - 0.08 * t);
    float fine = fbm(p * 5.0 + 4.5 * q);

    // Combine into crisp organic watercolor washes + edge pooling
    float wash = clamp(baseF * 0.55 + veins * 0.35 + fine * 0.18, 0.0, 1.0);
    float band1 = smoothstep(0.24, 0.52, wash);
    float band2 = smoothstep(0.50, 0.76, wash);
    float band3 = smoothstep(0.72, 0.92, wash);

    // Simulated watercolor edge ring where pigment settles
    float rim = smoothstep(0.44, 0.51, wash) * (1.0 - smoothstep(0.51, 0.59, wash));

    // Eye-pleasing Ocean Teal + Soft Sky/Seafoam palette (not harsh B&W)
    vec3 deepInk   = vec3(0.06, 0.15, 0.22);   // deep ocean slate-teal
    vec3 midTeal   = vec3(0.16, 0.41, 0.52);   // rich cerulean teal
    vec3 seafoam   = vec3(0.52, 0.80, 0.79);   // calm seafoam pigment
    vec3 skyMist   = vec3(0.78, 0.89, 0.95);   // soft luminous mist
    vec3 rimTint   = vec3(0.09, 0.24, 0.33);   // darker edge bleed

    vec3 col = mix(deepInk, midTeal, band1);
    col = mix(col, seafoam, band2 * 0.88);
    col = mix(col, skyMist, band3 * 0.72);
    col = mix(col, rimTint, rim * 0.45);

    // Subtle cold-press watercolor paper grain
    float grain = (hash(gl_FragCoord.xy) - 0.5) * 0.025;
    gl_FragColor = vec4(clamp(col + grain, 0.0, 1.0), 1.0);
  }
`;

export default function WatercolorBg() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const gl = canvas?.getContext("webgl", { alpha: false, antialias: false });
    if (!gl) return;

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };

    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(prog, "u_res");
    const uTime = gl.getUniformLocation(prog, "u_time");

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    resize();
    window.addEventListener("resize", resize);

    let raf;
    const start = performance.now();
    const render = (now) => {
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, (now - start) / 1000);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      gl.deleteProgram(prog);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: "fixed",
        inset: 0,
        width: "100vw",
        height: "100vh",
        zIndex: 0,
        pointerEvents: "none",
      }}
    />
  );
}