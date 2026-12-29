// The popup owns this small, isolated WebGL context. Only a single source
// crop crosses the extension message channel per selection. No live readback.
"use strict";
globalThis.VEPreview = (() => {
  let pending, renderer, sample, selection, token = 0, retryCount = 0, activeId;
  const get = id => document.getElementById(id);
  async function asset(file, format) {
    const r = await fetch((globalThis.browser ?? globalThis.chrome).runtime.getURL(file));
    if (!r.ok) throw new Error("Unavailable preview asset");
    return r[format]();
  }
  async function createRenderer() {
    const [source, lut] = await Promise.all([
      asset("content.js","text"), asset("third_party/ravu-lite/ravu-lite-lut3.bin","arrayBuffer")
    ]);
    // Read the exact GLSL literals shipped in the content script as data.
    const shader = name => {
      const marker = "const " + name + " = " + String.fromCharCode(96);
      const start = source.indexOf(marker);
      if (start < 0) throw new Error("Missing spatial shader");
      return source.slice(start+marker.length,source.indexOf(String.fromCharCode(96)+";",start+marker.length));
    };
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2",{antialias:false,alpha:false,depth:false});
    if (!gl) throw new Error("Preview requires WebGL2");
    const float = gl.getExtension("EXT_color_buffer_float");
    const programs = new Map();
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
    function program(kind) {
      if (programs.has(kind)) return programs.get(kind);
      const p = gl.createProgram();
      const vertex = shader(["step1","EASU_FRAG"].includes(kind)?"VERT":"VERT_PLAIN");
      const fragment = globalThis.__fvRavuShaders[kind] || shader(kind);
      for (const [type,text] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
        const stage = gl.createShader(type);
        gl.shaderSource(stage,text);gl.compileShader(stage);gl.attachShader(p,stage);gl.deleteShader(stage);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error("Preview shader unavailable");
      programs.set(kind,p);
      return p;
    }
    function texture(w,h,fp=false,data=null) {
      const t=gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,t);
      for (const k of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D,k,gl.CLAMP_TO_EDGE);
      for (const k of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D,k,fp?gl.NEAREST:gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D,0,fp?gl.RGBA16F:gl.RGBA8,w,h,0,gl.RGBA,fp?gl.FLOAT:gl.UNSIGNED_BYTE,data);
      return t;
    }
    const weights=texture(13,288,true,new Float32Array(lut));
    const fb=gl.createFramebuffer();
    function draw(kind,target,w,h,inputs,uniforms={}) {
      gl.bindFramebuffer(gl.FRAMEBUFFER,target?fb:null);
      if (target) gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target,0);
      const p=program(kind);
      gl.viewport(0,0,w,h);gl.useProgram(p);
      Object.entries(inputs).forEach(([name,t],unit)=>{
        gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,t);
        gl.uniform1i(gl.getUniformLocation(p,name),unit);
      });
      for (const [key,value] of Object.entries(uniforms)) {
        const loc=gl.getUniformLocation(p,key);
        if (Array.isArray(value)) gl.uniform2f(loc,...value);
        else if (key==="u_gradient_count") gl.uniform1i(loc,value);
        else gl.uniform1f(loc,value);
      }
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    let cached = null;
    return (image,settings) => {
      if (!image) { if (cached) gl.deleteTexture(cached.up);cached=null;return; }
      // Fixed 2x magnification makes the comparison legible even on a small display.
      const w=image.naturalWidth,h=image.naturalHeight,W=w*2,H=h*2;
      if (cached?.image!==image || cached.mode!==settings.mode) {
        if (cached) gl.deleteTexture(cached.up);
        cached=null;
        canvas.width=W;canvas.height=H;
        const src=texture(w,h),up=texture(W,H),temporary=[src];
        gl.bindTexture(gl.TEXTURE_2D,src);
        gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,image);
        try {
          if (settings.mode==="ravu") {
            const cls=texture(w,h),packed=texture(w,h,!!float);
            temporary.push(cls,packed);
            draw("classify",cls,w,h,{u_source:src},{u_gradient_count:9});
            draw("step1",packed,w,h,{u_source:src,u_lut:weights,u_classification:cls});
            draw("compose",up,W,H,{u_source:src,u_packed:packed},{u_source_size:[w,h],u_output_texel:[1/W,1/H]});
          } else draw("EASU_FRAG",up,W,H,{u_tex:src});
          cached={up,image,mode:settings.mode};
        } finally {
          for (const t of temporary) gl.deleteTexture(t);
          if (!cached) gl.deleteTexture(up);
        }
      }
      draw("FRAG",null,W,H,{u_tex:cached.up},{u_texel:[1/W,1/H],u_strength:.85*settings.strength/100,u_noise_guard:settings.protectNoise?1:0});
      if (gl.isContextLost() || gl.getError()!==gl.NO_ERROR) throw new Error("Preview failed");
      return canvas.toDataURL("image/png");
    };
  }
  function clear() {
    token++;selection=null;sample=null;renderer?.(null);
    get("preview").hidden=true;
    for (const id of ["previewOriginal","previewEnhanced"]) get(id).removeAttribute("src");
  }
  async function update(state,request) {
    const {settings,feed}=state;
    if (!feed?.id || !state.visible || !state.hasVisibleVideo || state.status!=="ok" ||
        !["ravu","rcas"].includes(settings.mode)) { clear();return; }
    if (activeId!==feed.id) { activeId=feed.id;retryCount=0; }
    const key=[feed.id,settings.mode,settings.strength,settings.protectNoise].join("/");
    if (selection===key) return;
    if (sample?.id!==feed.id) clear();
    selection=key;
    const job=++token;
    try {
      if (!sample) {
        const frame=await request();
        if (job!==token) return;
        if (frame?.session!==feed.id || !frame.original?.startsWith("data:image/png;base64,")) {
          // A decoder may still be between frames when the popup opens.
          // Retry on the next status poll, never continuously on protected video.
          if (retryCount++ < 2) selection=null;
          return;
        }
        retryCount=0;
        const image=new Image();image.src=frame.original;await image.decode();
        if (job!==token) return;
        sample={image,id:feed.id};
      }
      renderer ??= await (pending ??= createRenderer());
      if (job!==token) return;
      const enhanced=renderer(sample.image,settings);
      get("previewOriginal").src=sample.image.src;
      get("previewEnhanced").src=enhanced;
      get("preview").hidden=false;
    } catch {
      if (job===token) {get("preview").hidden=true;pending=renderer=null;}
    }
  }
  return {clear,update};
})();
