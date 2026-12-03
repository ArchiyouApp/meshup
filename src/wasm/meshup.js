let wasm;

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

function debugString(val) {
    // primitive types
    const type = typeof val;
    if (type == 'number' || type == 'boolean' || val == null) {
        return  `${val}`;
    }
    if (type == 'string') {
        return `"${val}"`;
    }
    if (type == 'symbol') {
        const description = val.description;
        if (description == null) {
            return 'Symbol';
        } else {
            return `Symbol(${description})`;
        }
    }
    if (type == 'function') {
        const name = val.name;
        if (typeof name == 'string' && name.length > 0) {
            return `Function(${name})`;
        } else {
            return 'Function';
        }
    }
    // objects
    if (Array.isArray(val)) {
        const length = val.length;
        let debug = '[';
        if (length > 0) {
            debug += debugString(val[0]);
        }
        for(let i = 1; i < length; i++) {
            debug += ', ' + debugString(val[i]);
        }
        debug += ']';
        return debug;
    }
    // Test for built-in
    const builtInMatches = /\[object ([^\]]+)\]/.exec(toString.call(val));
    let className;
    if (builtInMatches && builtInMatches.length > 1) {
        className = builtInMatches[1];
    } else {
        // Failed to match the standard '[object ClassName]'
        return toString.call(val);
    }
    if (className == 'Object') {
        // we're a user defined class or Object
        // JSON.stringify avoids problems with cycles, and is generally much
        // easier than looping through ownProperties of `val`.
        try {
            return 'Object(' + JSON.stringify(val) + ')';
        } catch (_) {
            return 'Object';
        }
    }
    // errors
    if (val instanceof Error) {
        return `${val.name}: ${val.message}\n${val.stack}`;
    }
    // TODO we could test for more things here, like `Set`s and `Map`s.
    return className;
}

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

let cachedFloat64ArrayMemory0 = null;
function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(ptr, len);
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayJsValueToWasm0(array, malloc) {
    const ptr = malloc(array.length * 4, 4) >>> 0;
    for (let i = 0; i < array.length; i++) {
        const add = addToExternrefTable0(array[i]);
        getDataViewMemory0().setUint32(ptr + 4 * i, add, true);
    }
    WASM_VECTOR_LEN = array.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    }
}

let WASM_VECTOR_LEN = 0;

const BooleanRegion3DJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_booleanregion3djs_free(ptr >>> 0, 1));

const ClosestPointResultJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_closestpointresultjs_free(ptr >>> 0, 1));

const Curve3DJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_curve3djs_free(ptr >>> 0, 1));

const CurveImportJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_curveimportjs_free(ptr >>> 0, 1));

const EdgeProjectionResultJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_edgeprojectionresultjs_free(ptr >>> 0, 1));

const Matrix4JsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_matrix4js_free(ptr >>> 0, 1));

const MeshJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_meshjs_free(ptr >>> 0, 1));

const PlaneJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_planejs_free(ptr >>> 0, 1));

const Point3JsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_point3js_free(ptr >>> 0, 1));

const PolygonJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_polygonjs_free(ptr >>> 0, 1));

const RaycastHitJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_raycasthitjs_free(ptr >>> 0, 1));

const SdfSampleJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_sdfsamplejs_free(ptr >>> 0, 1));

const SectionElevationResultJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_sectionelevationresultjs_free(ptr >>> 0, 1));

const SketchJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_sketchjs_free(ptr >>> 0, 1));

const Vector3JsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_vector3js_free(ptr >>> 0, 1));

const VertexJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_vertexjs_free(ptr >>> 0, 1));

/**
 * A boolean-result region: an exterior curve and the hole curves it owns.
 * Mirrors curvo's `BooleanRegionJs` for the hypercurve-backed `Curve3DJs`.
 */
export class BooleanRegion3DJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(BooleanRegion3DJs.prototype);
        obj.__wbg_ptr = ptr;
        BooleanRegion3DJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        BooleanRegion3DJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_booleanregion3djs_free(ptr, 0);
    }
    /**
     * Number of holes.
     * @returns {number}
     */
    holeCount() {
        const ret = wasm.booleanregion3djs_holeCount(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The interior hole curves.
     * @returns {Curve3DJs[]}
     */
    holes() {
        const ret = wasm.booleanregion3djs_holes(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The exterior boundary curve.
     * @returns {Curve3DJs}
     */
    get exterior() {
        const ret = wasm.booleanregion3djs_exterior(this.__wbg_ptr);
        return Curve3DJs.__wrap(ret);
    }
}
if (Symbol.dispose) BooleanRegion3DJs.prototype[Symbol.dispose] = BooleanRegion3DJs.prototype.free;

/**
 * Result of a closest-surface-point query returned to JavaScript.
 */
export class ClosestPointResultJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ClosestPointResultJs.prototype);
        obj.__wbg_ptr = ptr;
        ClosestPointResultJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ClosestPointResultJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_closestpointresultjs_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get pointX() {
        const ret = wasm.closestpointresultjs_point_x(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get pointY() {
        const ret = wasm.closestpointresultjs_point_y(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get pointZ() {
        const ret = wasm.closestpointresultjs_point_z(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get distance() {
        const ret = wasm.closestpointresultjs_distance(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get normalX() {
        const ret = wasm.closestpointresultjs_normal_x(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get normalY() {
        const ret = wasm.closestpointresultjs_normal_y(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get normalZ() {
        const ret = wasm.closestpointresultjs_normal_z(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {boolean}
     */
    get isInside() {
        const ret = wasm.closestpointresultjs_is_inside(this.__wbg_ptr);
        return ret !== 0;
    }
}
if (Symbol.dispose) ClosestPointResultJs.prototype[Symbol.dispose] = ClosestPointResultJs.prototype.free;

/**
 * A planar 3D curve: a frame plus its local 2D hypercurve geometry.
 */
export class Curve3DJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Curve3DJs.prototype);
        obj.__wbg_ptr = ptr;
        Curve3DJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        Curve3DJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_curve3djs_free(ptr, 0);
    }
    /**
     * Close the curve by appending a straight segment from its end back to its start,
     * preserving every existing span. Returns an equivalent curve when already closed.
     * @returns {Curve3DJs}
     */
    closePath() {
        const ret = wasm.curve3djs_closePath(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Number of interior holes.
     * @returns {number}
     */
    holeCount() {
        const ret = wasm.curve3djs_holeCount(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * A helix about `direction` through `pivot`, with the geometry of brep's helix (see
     * [`SpaceCurve::helix`]): `angle` and `cone_semi_angle` in degrees.
     * @param {number} radius
     * @param {number} height
     * @param {number} angle
     * @param {Point3Js} pivot
     * @param {Vector3Js} direction
     * @param {boolean} lefthand
     * @param {number | null} [cone_semi_angle]
     * @returns {Curve3DJs}
     */
    static makeHelix(radius, height, angle, pivot, direction, lefthand, cone_semi_angle) {
        _assertClass(pivot, Point3Js);
        _assertClass(direction, Vector3Js);
        const ret = wasm.curve3djs_makeHelix(radius, height, angle, pivot.__wbg_ptr, direction.__wbg_ptr, lefthand, !isLikeNone(cone_semi_angle), isLikeNone(cone_semi_angle) ? 0 : cone_semi_angle);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Unit tangent at normalised arc-length parameter `t` in `[0, 1]`.
     * @param {number} t
     * @returns {Vector3Js}
     */
    tangentAt(t) {
        const ret = wasm.curve3djs_tangentAt(this.__wbg_ptr, t);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Vector3Js.__wrap(ret[0]);
    }
    /**
     * Tessellate to 3D points.
     * @param {number | null} [tol]
     * @returns {Point3Js[]}
     */
    tessellate(tol) {
        const ret = wasm.curve3djs_tessellate(this.__wbg_ptr, !isLikeNone(tol), isLikeNone(tol) ? 0 : tol);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Construct a circle of `radius` centred at `center`, in the plane whose
     * normal is `normal`.
     * @param {number} radius
     * @param {Point3Js} center
     * @param {Vector3Js} normal
     * @returns {Curve3DJs}
     */
    static makeCircle(radius, center, normal) {
        _assertClass(center, Point3Js);
        _assertClass(normal, Vector3Js);
        const ret = wasm.curve3djs_makeCircle(radius, center.__wbg_ptr, normal.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * The area the region encloses: the boundary's unsigned area minus that of every hole,
     * never below zero. `area()` stays the boundary's own signed area.
     * @returns {number}
     */
    regionArea() {
        const ret = wasm.curve3djs_regionArea(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0];
    }
    /**
     * Rotate the curve by `angle` radians about a world axis through the origin.
     * A planar curve rotates rigidly, so only its frame changes.
     * @param {number} angle
     * @param {number} ax
     * @param {number} ay
     * @param {number} az
     * @returns {Curve3DJs}
     */
    rotateAxis(angle, ax, ay, az) {
        const ret = wasm.curve3djs_rotateAxis(this.__wbg_ptr, angle, ax, ay, az);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Every exact span, described by the parameters a file format needs to write it.
     *
     * One entry per span, in order, matching [`Self::segment_count`]. Each is a plain JS
     * object tagged by `kind`, carrying world-space 3D points and — for arcs and conics —
     * the centre, radius, sweep and axes that define the underlying circle or ellipse.
     *
     * This exists because the other accessors answer questions a *writer* cannot use.
     * `subtype()` names the whole curve, not a span, and has no name for "lines and arcs
     * mixed"; `controlPoints()` returns span endpoints, which is an arc's chord; `knots()`
     * and `weights()` are empty unless the curve is one single NURBS span. Given only
     * those, an exporter has to guess — and both of meshup's exporters guessed wrong, one
     * re-deriving an arc's circle from three tessellated samples and the other writing a
     * malformed SPLINE for any curve with a fillet in it.
     *
     * Deliberately plain data rather than a list of exported objects: a `Vec` of
     * `#[wasm_bindgen]` structs would hand back N handles for the caller to `free()` on
     * every export, and this crate has already been bitten by wasm-bindgen ownership
     * (see `Curve3DJs::concat`, which must take its operand by reference, and
     * `tests/unit/wasmOwnership.test.ts`). Plain objects own nothing.
     * @returns {any}
     */
    spanParams() {
        const ret = wasm.curve3djs_spanParams(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * Unit tangents at many normalised arc-length parameters `ts` at once — `tangentAt`
     * in one go, with the same single arc-length table as [`Self::points_at`].
     * @param {Float64Array} ts
     * @returns {Vector3Js[]}
     */
    tangentsAt(ts) {
        const ptr0 = passArrayF64ToWasm0(ts, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.curve3djs_tangentsAt(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v2;
    }
    /**
     * The curve's plane as three vectors `[normal, localX, localY]`.
     * @returns {Vector3Js[]}
     */
    getOnPlane() {
        const ret = wasm.curve3djs_getOnPlane(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Parameter domain. Curves are re-parameterised by normalised arc length,
     * so the domain is always `[0, 1]`.
     * @returns {Float64Array}
     */
    knotsDomain() {
        const ret = wasm.curve3djs_knotsDomain(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * Construct a full **ellipse** (closed) with semi-axes `radius_x`/`radius_y`,
     * its major axis rotated `rotation` radians in-plane, centred at `center`, in
     * the plane whose normal is `normal`. Backed by exact rational conic spans.
     * @param {number} radius_x
     * @param {number} radius_y
     * @param {number} rotation
     * @param {Point3Js} center
     * @param {Vector3Js} normal
     * @returns {Curve3DJs}
     */
    static makeEllipse(radius_x, radius_y, rotation, center, normal) {
        _assertClass(center, Point3Js);
        _assertClass(normal, Vector3Js);
        const ret = wasm.curve3djs_makeEllipse(radius_x, radius_y, rotation, center.__wbg_ptr, normal.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Construct a polyline (open or closed) through 3D control points.
     * @param {Point3Js[]} points
     * @param {boolean} closed
     * @returns {Curve3DJs}
     */
    static makePolyline(points, closed) {
        const ptr0 = passArrayJsValueToWasm0(points, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.curve3djs_makePolyline(ptr0, len0, closed);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Number of exact spans.
     * @returns {number}
     */
    segmentCount() {
        const ret = wasm.curve3djs_segmentCount(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * A copy of this curve without any holes — the bare boundary.
     * @returns {Curve3DJs}
     */
    withoutHoles() {
        const ret = wasm.curve3djs_withoutHoles(this.__wbg_ptr);
        return Curve3DJs.__wrap(ret);
    }
    /**
     * Defining vertices (span endpoints) as 3D points.
     *
     * One point per exact span, plus the final endpoint on an open curve — so an ellipse
     * yields its four conic span joints, not several hundred sampled points.
     * @returns {Point3Js[]}
     */
    controlPoints() {
        const ret = wasm.curve3djs_controlPoints(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Split this open curve at every point where `cutter` crosses it, EXACTLY.
     *
     * The pieces are trimmed with hypercurve's `trim_between_points` between the curve's own
     * endpoints and the exact crossings, so a piece ends precisely on the cutter instead of at
     * the nearest sampled arc-length parameter. (`trim(t0, t1)` cannot do this: it maps a
     * fraction of arc length onto f64 parameters, and the arc length of an arc is
     * transcendental — there is no exact fraction to trim at.)
     *
     * Returns the pieces in order along the curve; a single piece means nothing crossed.
     * @param {Curve3DJs} cutter
     * @returns {Curve3DJs[]}
     */
    splitAtCurve(cutter) {
        _assertClass(cutter, Curve3DJs);
        const ret = wasm.curve3djs_splitAtCurve(this.__wbg_ptr, cutter.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Extend this open curve at `side` until it ends EXACTLY on `other`.
     *
     * The whole operation stays inside hypercurve's exact arithmetic: the crossing is found
     * exactly, kept as a `Point2` with `Real` coordinates, and handed to
     * `extend_endpoint_to_point`, which rebuilds the end segment with that point verbatim as
     * its endpoint. The result therefore *touches* the other curve — not to 1e-6, not to
     * 1e-12, but exactly.
     *
     * That distinction is the whole point. Measuring the reach in JavaScript and calling
     * `extend(length)` lands the endpoint `anchor + direction * length`, which misses the
     * crossing by a float residue; and since every boolean here is exact, a curve that stops a
     * residue short of the shape it was extended to does not meet it at all — a cut along the
     * two of them leaves a hair-thin bridge rather than separating the piece.
     *
     * Errors (so the caller can fall back) when: the curve is closed, either side is not
     * line/arc geometry, the two are not coplanar, the end segment is an arc, or nothing
     * crosses the probe ahead of the endpoint.
     * @param {Curve3DJs} other
     * @param {string} side
     * @returns {Curve3DJs}
     */
    extendToCurve(other, side) {
        _assertClass(other, Curve3DJs);
        const ptr0 = passStringToWasm0(side, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.curve3djs_extendToCurve(this.__wbg_ptr, other.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Merge runs of adjacent, same-direction line segments into one.
     *
     * Collinearity is certified exactly by hypercurve, which also handles the closed seam and
     * leaves arcs and deliberate collinear reversals alone. An exact path has no native
     * segment topology to merge, so it is returned unchanged.
     * @returns {Curve3DJs}
     */
    mergeCollinear() {
        const ret = wasm.curve3djs_mergeCollinear(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * The arc-length parameter (in `[0, 1]`) at absolute length `len`.
     * @param {number} len
     * @returns {number}
     */
    paramAtLength(len) {
        const ret = wasm.curve3djs_paramAtLength(this.__wbg_ptr, len);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0];
    }
    /**
     * Whether the curve crosses itself away from its shared vertices.
     *
     * Decided exactly by hypercurve, with the predicates its intersection kernel uses and an
     * AABB prefilter — not by sampling. An exact path (conic / Bezier / spline) has no native
     * self-contact query, so it is answered on its certified line projection, which is what
     * the caller was doing for every curve.
     * @param {number | null} [tol]
     * @returns {boolean}
     */
    selfIntersects(tol) {
        const ret = wasm.curve3djs_selfIntersects(this.__wbg_ptr, !isLikeNone(tol), isLikeNone(tol) ? 0 : tol);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
    /**
     * Construct a smooth NURBS curve of `degree` (>= 2) interpolating the given 3D points.
     *
     * Stored as the **exact** spline. This used to compute the NURBS and then immediately
     * discard it for a 1e-5-chord polyline, so a spline arrived in meshup as ~2400
     * degree-1 segments: `degree()` reported 1, `controlPoints()` returned thousands of
     * sampled points rather than the solved control net, and every downstream operation
     * worked on line work.
     * @param {Point3Js[]} points
     * @param {number} degree
     * @returns {Curve3DJs}
     */
    static makeInterpolated(points, degree) {
        const ptr0 = passArrayJsValueToWasm0(points, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.curve3djs_makeInterpolated(ptr0, len0, degree);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Rotate the curve by a unit quaternion `(w, x, y, z)` about the origin.
     * @param {number} w
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {Curve3DJs}
     */
    rotateQuaternion(w, x, y, z) {
        const ret = wasm.curve3djs_rotateQuaternion(this.__wbg_ptr, w, x, y, z);
        return Curve3DJs.__wrap(ret);
    }
    /**
     * Per-axis scale about `origin`, exact for **closed** curves.
     *
     * A per-axis scale is not a similarity, so hypercurve's `transform_similarity` cannot
     * express it — but the map it induces *within* the curve's plane is a plain 2D affine,
     * and `CurveRegion2::transform_affine` accepts one. Scaling a circle by `[2, 1, 1]`
     * therefore yields an exact **ellipse** of rational conic spans.
     *
     * Returns an error for open curves (a region is required) and for a scale that
     * collapses the plane; the caller falls back to resampling.
     * @param {number} sx
     * @param {number} sy
     * @param {number} sz
     * @param {Point3Js} origin
     * @returns {Curve3DJs}
     */
    scaleNonUniform(sx, sy, sz, origin) {
        _assertClass(origin, Point3Js);
        const ret = wasm.curve3djs_scaleNonUniform(this.__wbg_ptr, sx, sy, sz, origin.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Construct an **elliptical arc** from `start_angle` to `end_angle` (radians,
     * in the pre-rotation circle parameter). A full turn yields a closed ellipse.
     * Semi-axes `radius_x`/`radius_y`, rotated `rotation` radians in-plane, centred
     * at `center`, in the plane whose normal is `normal`.
     * @param {number} radius_x
     * @param {number} radius_y
     * @param {number} rotation
     * @param {number} start_angle
     * @param {number} end_angle
     * @param {Point3Js} center
     * @param {Vector3Js} normal
     * @returns {Curve3DJs}
     */
    static makeEllipticalArc(radius_x, radius_y, rotation, start_angle, end_angle, center, normal) {
        _assertClass(center, Point3Js);
        _assertClass(normal, Vector3Js);
        const ret = wasm.curve3djs_makeEllipticalArc(radius_x, radius_y, rotation, start_angle, end_angle, center.__wbg_ptr, normal.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Tessellate each native segment separately, returning a JS array of flat 3D
     * point arrays (`Array<Float64Array>`, `[x,y,z,...]` per segment). Lets the TS
     * layer rebuild a faithful compound curve (one span per arc/line) instead of a
     * single flattened polyline.
     * @param {number | null} [tol]
     * @returns {any}
     */
    segmentTessellations(tol) {
        const ret = wasm.curve3djs_segmentTessellations(this.__wbg_ptr, !isLikeNone(tol), isLikeNone(tol) ? 0 : tol);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * The arc-length parameter (in `[0, 1]`) of the tessellation vertex closest
     * to the given 3D point.
     * @param {Point3Js} p
     * @returns {number}
     */
    paramClosestToPoint(p) {
        _assertClass(p, Point3Js);
        const ret = wasm.curve3djs_paramClosestToPoint(this.__wbg_ptr, p.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0];
    }
    /**
     * Signed area (closed curves only); `None`/error for open curves.
     * @returns {number}
     */
    area() {
        const ret = wasm.curve3djs_area(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0];
    }
    /**
     * World axis-aligned bounding box as `[minx,miny,minz, maxx,maxy,maxz]`.
     *
     * Solved exactly from the native geometry rather than min/maxed over a tessellation,
     * which always fell short on an arc bulge that was not a sample point (a 30°-rotated
     * 50x25 ellipse under-reported its x extent by ~4e-3).
     *
     * For each world axis `e`, `p·e = origin·e + u*(x·e) + v*(y·e)` is a linear functional
     * of the local coordinates, so its extent is an exact support query in the in-plane
     * direction `(x·e, y·e)` — see [`hcurve::support_extent`]. A degenerate direction
     * (world axis perpendicular to the plane) contributes only the origin term.
     *
     * A curve in space is measured over its own tessellation.
     * @param {number | null} [tol]
     * @returns {Float64Array}
     */
    bbox(tol) {
        const ret = wasm.curve3djs_bbox(this.__wbg_ptr, !isLikeNone(tol), isLikeNone(tol) ? 0 : tol);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * Native sub-curve between arc-length fractions `t0`, `t1` in `[0, 1]`,
     * preserving line/arc segments exactly (no tessellation). Always open.
     *
     * An exact [`Geom::Path`] still goes through a line approximation: the cut points are
     * given as *arc-length* fractions, and inverting arc length on a rational conic has no
     * closed form (hypercurve exposes `inverse_length_parameter_region` for polynomial
     * Bezier spans only). Trimming a conic exactly needs that inversion, not just
     * `Curve2::subcurve`, which takes a curve parameter.
     * @param {number} t0
     * @param {number} t1
     * @returns {Curve3DJs}
     */
    trim(t0, t1) {
        const ret = wasm.curve3djs_trim(this.__wbg_ptr, t0, t1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * The knot vector, when this curve is carried by a single spline span.
     *
     * Empty for line/arc geometry and for multi-span paths, which have no single knot
     * vector. Line/arc curves are re-parameterised by arc length instead.
     * @returns {Float64Array}
     */
    knots() {
        const ret = wasm.curve3djs_knots(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * Uniform scale about the world origin (hypercurve supports only uniform,
     * similarity scaling of planar curves).
     * @param {number} s
     * @returns {Curve3DJs}
     */
    scale(s) {
        const ret = wasm.curve3djs_scale(this.__wbg_ptr, s);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * One `Curve3DJs` per exact span (each an open single-span curve). A conic or spline
     * span comes back as an exact single-span path, not as a chord.
     * @returns {Curve3DJs[]}
     */
    spans() {
        const ret = wasm.curve3djs_spans(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Whether the curve is closed.
     * @returns {boolean}
     */
    closed() {
        const ret = wasm.curve3djs_closed(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Join this curve with `others`, in order, into one connected curve.
     *
     * Every span is carried across exactly and gaps are bridged with straight connectors,
     * so joining an arc to a line keeps the arc. The TypeScript layer used to do this by
     * concatenating `controlPoints()` and running a polyline through them — and since
     * `controlPoints()` yields only span *endpoints*, a semicircle became its chord. That
     * is why `Sketch().lineTo().arcTo().close()` lost its arcs: every `Sketch.end()`
     * funnels through that join.
     *
     * `others` are mapped into this curve's plane by an exact similarity. With an operand
     * out of that plane the result is a curve in space.
     * NOTE: takes `other` by REFERENCE, one curve at a time, and callers fold.
     *
     * It originally took `Vec<Curve3DJs>`, which looks natural but is a trap: wasm-bindgen
     * unwraps each element by *destroying it into a raw pointer*, so every operand's JS
     * wrapper was freed on the way in. Callers that reused an input afterwards — and
     * `Curve.Compound()` sits under every `Sketch.end()` and `ShapeCollection.combine()` —
     * then hit "null pointer passed to rust". A borrowed argument cannot do that.
     * @param {Curve3DJs} other
     * @returns {Curve3DJs}
     */
    concat(other) {
        _assertClass(other, Curve3DJs);
        const ret = wasm.curve3djs_concat(this.__wbg_ptr, other.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Effective polynomial degree: the max over exact spans (line = 1, arc/conic/quadratic
     * = 2, cubic and above = 3+). A native re-architecture of curvo's single-NURBS
     * `degree()`. An ellipse is degree 2 and an interpolated NURBS reports its real degree,
     * where both used to report 1 from the line approximation.
     * @returns {number}
     */
    degree() {
        const ret = wasm.curve3djs_degree(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {number} length
     * @param {string} side
     * @returns {Curve3DJs}
     */
    extend(length, side) {
        const ptr0 = passStringToWasm0(side, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.curve3djs_extend(this.__wbg_ptr, length, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Fillet (round) interior corners with an arc of the given `radius`.
     * Corners where the radius does not fit are left sharp. Works on both closed
     * contours (every vertex) and open curve strings (interior vertices only —
     * the two free endpoints are not corners).
     *
     * `at`: optional corner (vertex) indices to fillet. Omit for every corner. Vertex `vi`
     * is the junction of segment `vi-1` and segment `vi`; closed curves start at 0, open
     * curves at 1. Indices are resolved on the TS side (see Curve.fillet) so the tolerance
     * policy for point matching stays out of the kernel.
     * @param {number} radius
     * @param {Uint32Array | null} [at]
     * @returns {Curve3DJs}
     */
    fillet(radius, at) {
        var ptr0 = isLikeNone(at) ? 0 : passArray32ToWasm0(at, wasm.__wbindgen_malloc);
        var len0 = WASM_VECTOR_LEN;
        const ret = wasm.curve3djs_fillet(this.__wbg_ptr, radius, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Approximate length / perimeter.
     * @param {number | null} [tol]
     * @returns {number}
     */
    length(tol) {
        const ret = wasm.curve3djs_length(this.__wbg_ptr, !isLikeNone(tol), isLikeNone(tol) ? 0 : tol);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0];
    }
    /**
     * Mirror across the plane through `origin` with unit normal `normal`.
     *
     * Costs nothing geometrically. A reflection `R` is affine, so for a planar curve
     * `R(o + x*u + y*v) = R(o) + R(x)*u + R(y)*v` — the local `(u, v)` coordinates are
     * unchanged and only the frame moves. A mirrored circle therefore stays two arc spans,
     * where this used to reflect the tessellated boundary and rebuild a ~500-segment
     * polyline, permanently destroying the geometry to apply an isometry.
     *
     * The reflected frame's normal is recomputed from `x cross y`, which correctly flips:
     * a reflection reverses orientation.
     * @param {Vector3Js} normal
     * @param {Point3Js} origin
     * @returns {Curve3DJs}
     */
    mirror(normal, origin) {
        _assertClass(normal, Vector3Js);
        _assertClass(origin, Point3Js);
        const ret = wasm.curve3djs_mirror(this.__wbg_ptr, normal.__wbg_ptr, origin.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * One-sided offset by `distance`, returning a new curve in the same frame.
     *
     * Line/arc geometry is offset natively: hypercurve miters line-line corners and joins
     * the rest with circular arcs, so `Circle(50).offset(10)` comes back as a circle of
     * radius 60 — two arc spans — rather than the 128-gon this used to produce by
     * tessellating the native result away.
     *
     * An exact path (conic / Bezier / spline) has no exact parallel — the offset of a
     * general rational curve is not itself rational — so it uses hypercurve's *certified*
     * Blend2D parallel, which stays a curve and carries a proven error bound. When
     * hypercurve declines (an authored corner it will not blend, or a self-intersecting
     * offset, which it does not trim), this falls back to offsetting a certified
     * projection, i.e. the previous behaviour.
     * `corner` selects how convex corners are reconnected: `"sharp"` (default) keeps them
     * points, `"round"` arcs every one, `"smooth"` mitres but arcs a spike. See
     * [`hcurve::CornerStyle`] — it was accepted and discarded by the TypeScript layer until
     * this parameter existed to carry it.
     * @param {number} distance
     * @param {number | null} [tol]
     * @param {string | null} [corner]
     * @returns {Curve3DJs}
     */
    offset(distance, tol, corner) {
        var ptr0 = isLikeNone(corner) ? 0 : passStringToWasm0(corner, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len0 = WASM_VECTOR_LEN;
        const ret = wasm.curve3djs_offset(this.__wbg_ptr, distance, !isLikeNone(tol), isLikeNone(tol) ? 0 : tol, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * A smooth curve through this curve's vertices (see [`SpaceCurve::smooth`]).
     * @returns {Curve3DJs}
     */
    smooth() {
        const ret = wasm.curve3djs_smooth(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Boolean against another closed curve (`union`/`intersection`/`difference`/
     * `xor`), computed on **native geometry** (arcs/lines preserved, nothing
     * tessellated). The other curve is mapped into this curve's plane by an exact
     * similarity; both must be closed and coplanar. Results are native regions
     * (exterior + holes) in this frame — feed them straight into further booleans
     * to keep chained ops fast and compact. Errors (→ caller may fall back) when
     * inputs are open / non-coplanar or hypercurve declines the topology.
     * @param {Curve3DJs} other
     * @param {string} op
     * @param {number | null} [_tol]
     * @returns {BooleanRegion3DJs[]}
     */
    boolean(other, op, _tol) {
        _assertClass(other, Curve3DJs);
        const ptr0 = passStringToWasm0(op, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.curve3djs_boolean(this.__wbg_ptr, other.__wbg_ptr, ptr0, len0, !isLikeNone(_tol), isLikeNone(_tol) ? 0 : _tol);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v2;
    }
    /**
     * Chamfer (bevel) interior corners, cutting back `setback` along each edge.
     * Works on both closed contours and open curve strings (interior vertices only).
     *
     * `at`: optional corner (vertex) indices to chamfer. Omit for every corner. Indexing
     * matches [`Curve3DJs::fillet`].
     * @param {number} setback
     * @param {Uint32Array | null} [at]
     * @returns {Curve3DJs}
     */
    chamfer(setback, at) {
        var ptr0 = isLikeNone(at) ? 0 : passArray32ToWasm0(at, wasm.__wbindgen_malloc);
        var len0 = WASM_VECTOR_LEN;
        const ret = wasm.curve3djs_chamfer(this.__wbg_ptr, setback, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Reverse the curve's direction.
     * @returns {Curve3DJs}
     */
    reverse() {
        const ret = wasm.curve3djs_reverse(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Classify the curve by its exact span families:
     * `Line` | `Arc` | `Circle` | `Rect` | `Polyline` | `Ellipse` | `Spline`.
     * @returns {string}
     */
    subtype() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.curve3djs_subtype(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The per-control-point weights, when this curve is carried by a single spline span.
     * Empty otherwise — a native arc is exact, not a weighted rational control net.
     * @returns {Float64Array}
     */
    weights() {
        const ret = wasm.curve3djs_weights(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * Deep copy.
     * @returns {Curve3DJs}
     */
    clone() {
        const ret = wasm.curve3djs_clone(this.__wbg_ptr);
        return Curve3DJs.__wrap(ret);
    }
    /**
     * Whether the geometry is curved anywhere — a circular arc, or any conic / Bezier /
     * spline span. Named for the line/arc case it was introduced for; on an exact path it
     * answers the same underlying question ("is this more than straight line work?"), which
     * the old line approximation always answered `false` to.
     * @returns {boolean}
     */
    hasArcs() {
        const ret = wasm.curve3djs_hasArcs(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Copies of the interior holes (empty for a curve without any).
     * @returns {Curve3DJs[]}
     */
    holes() {
        const ret = wasm.curve3djs_holes(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Construct a circular arc through three 3D points (open).
     * @param {Point3Js} start
     * @param {Point3Js} mid
     * @param {Point3Js} end
     * @returns {Curve3DJs}
     */
    static makeArc(start, mid, end) {
        _assertClass(start, Point3Js);
        _assertClass(mid, Point3Js);
        _assertClass(end, Point3Js);
        const ret = wasm.curve3djs_makeArc(start.__wbg_ptr, mid.__wbg_ptr, end.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Point at normalised arc-length parameter `t` in `[0, 1]`.
     * @param {number} t
     * @returns {Point3Js}
     */
    pointAt(t) {
        const ret = wasm.curve3djs_pointAt(this.__wbg_ptr, t);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Point3Js.__wrap(ret[0]);
    }
    /**
     * Intersection points with another curve (both projected into this frame),
     * returned as 3D points.
     * @param {Curve3DJs} other
     * @param {number | null} [tol]
     * @returns {Point3Js[]}
     */
    intersect(other, tol) {
        _assertClass(other, Curve3DJs);
        const ret = wasm.curve3djs_intersect(this.__wbg_ptr, other.__wbg_ptr, !isLikeNone(tol), isLikeNone(tol) ? 0 : tol);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Whether the curve lies in a plane. A curve in space does not.
     * @returns {boolean}
     */
    isPlanar() {
        const ret = wasm.curve3djs_isPlanar(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Construct a straight line between two 3D points (open).
     * @param {Point3Js} a
     * @param {Point3Js} b
     * @returns {Curve3DJs}
     */
    static makeLine(a, b) {
        _assertClass(a, Point3Js);
        _assertClass(b, Point3Js);
        const ret = wasm.curve3djs_makeLine(a.__wbg_ptr, b.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
    /**
     * Points at many normalised arc-length parameters `ts` at once: the points `pointAt`
     * gives one by one. On a spline or an ellipse every `pointAt` rebuilds the arc-length
     * table from a full tessellation; this builds it once for all of them.
     * @param {Float64Array} ts
     * @returns {Point3Js[]}
     */
    pointsAt(ts) {
        const ptr0 = passArrayF64ToWasm0(ts, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.curve3djs_pointsAt(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v2;
    }
    /**
     * Translate the curve by a world-space vector (moves the frame origin).
     * @param {Vector3Js} offset
     * @returns {Curve3DJs}
     */
    translate(offset) {
        _assertClass(offset, Vector3Js);
        const ret = wasm.curve3djs_translate(this.__wbg_ptr, offset.__wbg_ptr);
        return Curve3DJs.__wrap(ret);
    }
    /**
     * A copy of this curve with a copy of `hole` added to its holes.
     *
     * Returns a new curve rather than mutating: the TypeScript layer shares one kernel
     * curve between wrappers (`update(otherCurve)`), and a hole added in place would
     * appear on every wrapper holding it. A hole must be a closed curve; whether it lies
     * inside the boundary is the caller's business, as it always was.
     * @param {Curve3DJs} hole
     * @returns {Curve3DJs}
     */
    withHole(hole) {
        _assertClass(hole, Curve3DJs);
        const ret = wasm.curve3djs_withHole(this.__wbg_ptr, hole.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Curve3DJs.__wrap(ret[0]);
    }
}
if (Symbol.dispose) Curve3DJs.prototype[Symbol.dispose] = Curve3DJs.prototype.free;

/**
 * The result of importing a document into native curves: the `Curve3DJs` list plus any
 * non-fatal warnings (unsupported or skipped content).
 */
export class CurveImportJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(CurveImportJs.prototype);
        obj.__wbg_ptr = ptr;
        CurveImportJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CurveImportJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_curveimportjs_free(ptr, 0);
    }
    /**
     * Move the imported curves out (call once). Leaves the result empty.
     * @returns {Curve3DJs[]}
     */
    takeCurves() {
        const ret = wasm.curveimportjs_takeCurves(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Non-fatal warnings gathered during import (skipped elements/commands).
     * @returns {string[]}
     */
    get warnings() {
        const ret = wasm.curveimportjs_warnings(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) CurveImportJs.prototype[Symbol.dispose] = CurveImportJs.prototype.free;

/**
 * Edge projection result returned to JavaScript.
 *
 * Call `visiblePolylines()` / `hiddenPolylines()` to get the serialised
 * polyline data as a JS array of arrays of `[x, y, z]` triplets.
 */
export class EdgeProjectionResultJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(EdgeProjectionResultJs.prototype);
        obj.__wbg_ptr = ptr;
        EdgeProjectionResultJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        EdgeProjectionResultJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_edgeprojectionresultjs_free(ptr, 0);
    }
    /**
     * Returns hidden polylines as a JS value.
     *
     * Shape: `Array< Array<[x: number, y: number, z: number]> >`
     * @returns {any}
     */
    hiddenPolylines() {
        const ret = wasm.edgeprojectionresultjs_hiddenPolylines(this.__wbg_ptr);
        return ret;
    }
    /**
     * Returns visible polylines as a JS value.
     *
     * Shape: `Array< Array<[x: number, y: number, z: number]> >`
     * @returns {any}
     */
    visiblePolylines() {
        const ret = wasm.edgeprojectionresultjs_visiblePolylines(this.__wbg_ptr);
        return ret;
    }
    /**
     * Indices into `visiblePolylines()` whose source edge is a silhouette or
     * open-mesh boundary — i.e. the outer contour of the projection.
     * @returns {Uint32Array}
     */
    silhouetteIndices() {
        const ret = wasm.edgeprojectionresultjs_silhouetteIndices(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) EdgeProjectionResultJs.prototype[Symbol.dispose] = EdgeProjectionResultJs.prototype.free;

export class Matrix4Js {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Matrix4Js.prototype);
        obj.__wbg_ptr = ptr;
        Matrix4JsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        Matrix4JsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_matrix4js_free(ptr, 0);
    }
    /**
     * @param {number} m11
     * @param {number} m12
     * @param {number} m13
     * @param {number} m20
     * @param {number} m21
     * @param {number} m22
     * @param {number} m23
     * @param {number} m30
     * @param {number} m31
     * @param {number} m32
     * @param {number} m33
     * @param {number} m34
     * @param {number} m41
     * @param {number} m42
     * @param {number} m43
     * @param {number} m44
     */
    constructor(m11, m12, m13, m20, m21, m22, m23, m30, m31, m32, m33, m34, m41, m42, m43, m44) {
        const ret = wasm.matrix4js_new(m11, m12, m13, m20, m21, m22, m23, m30, m31, m32, m33, m34, m41, m42, m43, m44);
        this.__wbg_ptr = ret >>> 0;
        Matrix4JsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {Float64Array}
     */
    toArray() {
        const ret = wasm.matrix4js_toArray(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) Matrix4Js.prototype[Symbol.dispose] = Matrix4Js.prototype.free;

export class MeshJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(MeshJs.prototype);
        obj.__wbg_ptr = ptr;
        MeshJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    static __unwrap(jsValue) {
        if (!(jsValue instanceof MeshJs)) {
            return 0;
        }
        return jsValue.__destroy_into_raw();
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        MeshJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_meshjs_free(ptr, 0);
    }
    /**
     * @param {MeshJs} other
     * @returns {MeshJs}
     */
    difference(other) {
        _assertClass(other, MeshJs);
        const ret = wasm.meshjs_difference(this.__wbg_ptr, other.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} radius
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static octahedron(radius, metadata) {
        const ret = wasm.meshjs_octahedron(radius, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {any} points
     * @param {any} faces
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static polyhedron(points, faces, metadata) {
        const ret = wasm.meshjs_polyhedron(points, faces, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return MeshJs.__wrap(ret[0]);
    }
    /**
     * @returns {MeshJs}
     */
    convexHull() {
        const ret = wasm.meshjs_convexHull(this.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * Import a **3MF** package as a merged Mesh (geometry only).
     * @param {Uint8Array} data
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static from3MF(data, metadata) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_from3MF(ptr0, len0, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return MeshJs.__wrap(ret[0]);
    }
    /**
     * Import an **AMF** model (plain XML or zipped) as a merged Mesh.
     * @param {Uint8Array} data
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static fromAMF(data, metadata) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_fromAMF(ptr0, len0, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return MeshJs.__wrap(ret[0]);
    }
    /**
     * Import a **DXF** drawing (closed polylines / circles → faces) as a Mesh.
     * @param {Uint8Array} dxf_data
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static fromDXF(dxf_data, metadata) {
        const ptr0 = passArray8ToWasm0(dxf_data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_fromDXF(ptr0, len0, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return MeshJs.__wrap(ret[0]);
    }
    /**
     * Import a Wavefront **OBJ** mesh from its text content.
     * @param {string} obj_data
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static fromOBJ(obj_data, metadata) {
        const ptr0 = passStringToWasm0(obj_data, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_fromOBJ(ptr0, len0, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return MeshJs.__wrap(ret[0]);
    }
    /**
     * @param {SketchJs} sketch_js
     * @returns {MeshJs}
     */
    static fromSketch(sketch_js) {
        _assertClass(sketch_js, SketchJs);
        const ret = wasm.meshjs_fromSketch(sketch_js.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * Import a binary or ASCII **STL** mesh from raw bytes.
     * @param {Uint8Array} stl_data
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static fromSTL(stl_data, metadata) {
        const ptr0 = passArray8ToWasm0(stl_data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_fromSTL(ptr0, len0, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return MeshJs.__wrap(ret[0]);
    }
    /**
     * @param {Point3Js} start
     * @param {Point3Js} end
     * @param {number} radius1
     * @param {number} radius2
     * @param {number} segments
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static frustum_ptp(start, end, radius1, radius2, segments, metadata) {
        _assertClass(start, Point3Js);
        _assertClass(end, Point3Js);
        const ret = wasm.meshjs_frustum_ptp(start.__wbg_ptr, end.__wbg_ptr, radius1, radius2, segments, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} radius
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static icosahedron(radius, metadata) {
        const ret = wasm.meshjs_icosahedron(radius, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @returns {MeshJs}
     */
    renormalize() {
        const ret = wasm.meshjs_renormalize(this.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @returns {MeshJs}
     */
    triangulate() {
        const ret = wasm.meshjs_triangulate(this.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @returns {any}
     */
    boundingBox() {
        const ret = wasm.meshjs_boundingBox(this.__wbg_ptr);
        return ret;
    }
    /**
     * Import a **glTF 2.0** model (`.glb` or `.gltf`) as a single merged Mesh.
     *
     * `up_axis` names the up axis **inside the file**: "Y" for a conforming glTF (what
     * Blender and three.js write), "Z" for what meshup's own exporter writes. Unknown
     * values fall back to "Z" so this stays the mirror image of `toGLTF`.
     * @param {Uint8Array} data
     * @param {any} metadata
     * @param {string} up_axis
     * @returns {MeshJs}
     */
    static fromGLTF(data, metadata, up_axis) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(up_axis, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_fromGLTF(ptr0, len0, metadata, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return MeshJs.__wrap(ret[0]);
    }
    /**
     * @param {MeshJs} other
     * @returns {MeshJs}
     */
    intersection(other) {
        _assertClass(other, MeshJs);
        const ret = wasm.meshjs_intersection(this.__wbg_ptr, other.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * Whether this mesh is convex — the precondition for the per-shape
     * drawing strategies. See [`crate::mesh::Mesh::is_convex`].
     * @returns {boolean}
     */
    isConvex() {
        const ret = wasm.meshjs_isConvex(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {string}
     */
    toSTLASCII() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.meshjs_toSTLASCII(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    vertexCount() {
        const ret = wasm.meshjs_vertexCount(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Area-weighted centroid of the surface, or undefined when it has no area.
     * @returns {Point3Js | undefined}
     */
    areaCentroid() {
        const ret = wasm.meshjs_areaCentroid(this.__wbg_ptr);
        return ret === 0 ? undefined : Point3Js.__wrap(ret);
    }
    /**
     * @param {PolygonJs[]} polygons
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static fromPolygons(polygons, metadata) {
        const ptr0 = passArrayJsValueToWasm0(polygons, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_fromPolygons(ptr0, len0, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {MeshJs} other
     * @returns {MeshJs}
     */
    minkowskiSum(other) {
        _assertClass(other, MeshJs);
        const ret = wasm.meshjs_minkowskiSum(this.__wbg_ptr, other.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {MeshJs} other
     * @returns {boolean}
     */
    sameMetadata(other) {
        _assertClass(other, MeshJs);
        const ret = wasm.meshjs_sameMetadata(this.__wbg_ptr, other.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Sample the signed distance field at a query point.
     *
     * Returns a **negative** signed distance when inside the mesh.
     * Returns `undefined` if the mesh has no polygons.
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {SdfSampleJs | undefined}
     */
    sampleSdf(x, y, z) {
        const ret = wasm.meshjs_sampleSdf(this.__wbg_ptr, x, y, z);
        return ret === 0 ? undefined : SdfSampleJs.__wrap(ret);
    }
    /**
     * @param {number} lambda
     * @param {number} mu
     * @param {number} iterations
     * @param {boolean} preserve_boundaries
     * @returns {MeshJs}
     */
    taubinSmooth(lambda, mu, iterations, preserve_boundaries) {
        const ret = wasm.meshjs_taubinSmooth(this.__wbg_ptr, lambda, mu, iterations, preserve_boundaries);
        return MeshJs.__wrap(ret);
    }
    /**
     * @returns {Uint8Array}
     */
    toSTLBinary() {
        const ret = wasm.meshjs_toSTLBinary(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Minimum separating distance between this mesh and another.
     *
     * Returns `0.0` if they intersect.
     * @param {MeshJs} other
     * @returns {number}
     */
    distanceTo(other) {
        _assertClass(other, MeshJs);
        const ret = wasm.meshjs_distanceTo(this.__wbg_ptr, other.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} count
     * @param {number} radius
     * @param {number} start_angle
     * @param {number} end_angle
     * @returns {MeshJs}
     */
    distributeArc(count, radius, start_angle, end_angle) {
        const ret = wasm.meshjs_distributeArc(this.__wbg_ptr, count, radius, start_angle, end_angle);
        return MeshJs.__wrap(ret);
    }
    /**
     * All-hits raycast: every triangle intersection along the ray, sorted by distance.
     * @param {number} ox
     * @param {number} oy
     * @param {number} oz
     * @param {number} dx
     * @param {number} dy
     * @param {number} dz
     * @param {number} max_dist
     * @returns {RaycastHitJs[]}
     */
    raycastAll(ox, oy, oz, dx, dy, dz, max_dist) {
        const ret = wasm.meshjs_raycastAll(this.__wbg_ptr, ox, oy, oz, dx, dy, dz, max_dist);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Split this mesh by a plane into two halves.
     *
     * Returns `[front_mesh, back_mesh]` where:
     * - `front_mesh` contains polygons on the side the plane normal points toward.
     * - `back_mesh` contains polygons on the opposite side.
     *
     * Polygons spanning the plane are split at the intersection using
     * Sutherland-Hodgman clipping.  Coplanar polygons go to `front_mesh`.
     * Either half may be empty (zero polygons) if the mesh lies entirely on
     * one side of the plane.
     * @param {PlaneJs} plane
     * @returns {MeshJs[]}
     */
    splitByPlane(plane) {
        _assertClass(plane, PlaneJs);
        const ret = wasm.meshjs_splitByPlane(this.__wbg_ptr, plane.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Number of triangles (handy to sanity-check).
     * @returns {number}
     */
    triangleCount() {
        const ret = wasm.meshjs_triangleCount(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {number} quality_threshold
     * @param {number} max_edge_length
     * @param {number} curvature_threshold_deg
     * @returns {MeshJs}
     */
    adaptiveRefine(quality_threshold, max_edge_length, curvature_threshold_deg) {
        const ret = wasm.meshjs_adaptiveRefine(this.__wbg_ptr, quality_threshold, max_edge_length, curvature_threshold_deg);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {Point3Js} p
     * @returns {boolean}
     */
    containsVertex(p) {
        _assertClass(p, Point3Js);
        const ret = wasm.meshjs_containsVertex(this.__wbg_ptr, p.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @param {number} rows
     * @param {number} cols
     * @param {number} row_spacing
     * @param {number} col_spacing
     * @returns {MeshJs}
     */
    distributeGrid(rows, cols, row_spacing, col_spacing) {
        const ret = wasm.meshjs_distributeGrid(this.__wbg_ptr, rows, cols, row_spacing, col_spacing);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} density
     * @returns {any}
     */
    massProperties(density) {
        const ret = wasm.meshjs_massProperties(this.__wbg_ptr, density);
        return ret;
    }
    /**
     * Plain projection: the edges of `meshes` and the segments of free-standing
     * polylines flattened onto a plane, with nothing hidden and every line
     * drawn once. See [`crate::mesh::edge_projection::project_edges_flat`].
     *
     * - `points` / `counts` – polylines, as in `projectPolylines`.
     * - `feature_angle_deg` – as in `projectEdges`.
     * @param {MeshJs[]} meshes
     * @param {Float64Array} points
     * @param {Uint32Array} counts
     * @param {number} vx
     * @param {number} vy
     * @param {number} vz
     * @param {number} ox
     * @param {number} oy
     * @param {number} oz
     * @param {number} nx
     * @param {number} ny
     * @param {number} nz
     * @param {number} feature_angle_deg
     * @returns {EdgeProjectionResultJs}
     */
    static projectFlat(meshes, points, counts, vx, vy, vz, ox, oy, oz, nx, ny, nz, feature_angle_deg) {
        const ptr0 = passArrayJsValueToWasm0(meshes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_projectFlat(ptr0, len0, ptr1, len1, ptr2, len2, vx, vy, vz, ox, oy, oz, nx, ny, nz, feature_angle_deg);
        return EdgeProjectionResultJs.__wrap(ret);
    }
    /**
     * Project a query point onto the nearest mesh surface (BVH-accelerated).
     *
     * Returns `undefined` if the mesh has no polygons.
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {ClosestPointResultJs | undefined}
     */
    closestPoint(x, y, z) {
        const ret = wasm.meshjs_closestPoint(this.__wbg_ptr, x, y, z);
        return ret === 0 ? undefined : ClosestPointResultJs.__wrap(ret);
    }
    /**
     * @param {number} lambda
     * @param {number} iterations
     * @param {boolean} preserve_boundaries
     * @returns {MeshJs}
     */
    laplacianSmooth(lambda, iterations, preserve_boundaries) {
        const ret = wasm.meshjs_laplacianSmooth(this.__wbg_ptr, lambda, iterations, preserve_boundaries);
        return MeshJs.__wrap(ret);
    }
    /**
     * BVH-accelerated edge projection with hidden-line removal.
     *
     * - `(vx, vy, vz)` – view direction (normalised internally).
     * - `(ox, oy, oz)` – projection plane origin.
     * - `(nx, ny, nz)` – projection plane normal.
     * - `feature_angle_deg` – crease angle threshold in degrees (e.g. `15.0`).
     * - `n_samples` – HLR ray samples per edge segment (e.g. `8`).
     * - `occluders` – additional meshes that can occlude edges of `self`;
     *   `self` is always included as an occluder.
     * - `strategy` – which HLR algorithm to run: `"raycast"` (the sampling
     *   solver, and the default when omitted or unrecognised) or `"exact"`
     *   (analytic interval clipping). `n_samples` only affects `"raycast"`.
     * @param {number} vx
     * @param {number} vy
     * @param {number} vz
     * @param {number} ox
     * @param {number} oy
     * @param {number} oz
     * @param {number} nx
     * @param {number} ny
     * @param {number} nz
     * @param {number} feature_angle_deg
     * @param {number} n_samples
     * @param {MeshJs[]} occluders
     * @param {string | null} [strategy]
     * @returns {EdgeProjectionResultJs}
     */
    projectEdges(vx, vy, vz, ox, oy, oz, nx, ny, nz, feature_angle_deg, n_samples, occluders, strategy) {
        const ptr0 = passArrayJsValueToWasm0(occluders, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        var ptr1 = isLikeNone(strategy) ? 0 : passStringToWasm0(strategy, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len1 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_projectEdges(this.__wbg_ptr, vx, vy, vz, ox, oy, oz, nx, ny, nz, feature_angle_deg, n_samples, ptr0, len0, ptr1, len1);
        return EdgeProjectionResultJs.__wrap(ret);
    }
    /**
     * BVH-accelerated first-hit raycast.
     *
     * Returns the closest intersection along `origin + t * direction` where
     * `t ∈ [0, max_dist]`, or `undefined` if there is no hit.
     * @param {number} ox
     * @param {number} oy
     * @param {number} oz
     * @param {number} dx
     * @param {number} dy
     * @param {number} dz
     * @param {number} max_dist
     * @returns {RaycastHitJs | undefined}
     */
    raycastFirst(ox, oy, oz, dx, dy, dz, max_dist) {
        const ret = wasm.meshjs_raycastFirst(this.__wbg_ptr, ox, oy, oz, dx, dy, dz, max_dist);
        return ret === 0 ? undefined : RaycastHitJs.__wrap(ret);
    }
    /**
     * @param {number} normal_x
     * @param {number} normal_y
     * @param {number} normal_z
     * @param {number} offset
     * @returns {SketchJs}
     */
    sliceComponents(normal_x, normal_y, normal_z, offset) {
        const ret = wasm.meshjs_sliceComponents(this.__wbg_ptr, normal_x, normal_y, normal_z, offset);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} count
     * @param {Vector3Js} direction
     * @param {number} spacing
     * @returns {MeshJs}
     */
    distributeLinear(count, direction, spacing) {
        _assertClass(direction, Vector3Js);
        const ret = wasm.meshjs_distributeLinear(this.__wbg_ptr, count, direction.__wbg_ptr, spacing);
        return MeshJs.__wrap(ret);
    }
    /**
     * Merge coplanar, edge-adjacent faces back into n-gons. Applied
     * automatically after boolean ops; exposed for manual use too.
     * @returns {MeshJs}
     */
    reconstructNgons() {
        const ret = wasm.meshjs_reconstructNgons(this.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * Rotate this mesh by a unit quaternion given as components `(w, x, y, z)`.
     * The quaternion is normalized before use, so non-unit input is safe.
     * @param {number} w
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {MeshJs}
     */
    rotateQuaternion(w, x, y, z) {
        const ret = wasm.meshjs_rotateQuaternion(this.__wbg_ptr, w, x, y, z);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {number} length
     * @param {number} height
     * @param {number} shape_segments
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static teardropCylinder(width, length, height, shape_segments, metadata) {
        const ret = wasm.meshjs_teardropCylinder(width, length, height, shape_segments, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {string} object_name
     * @param {string} units
     * @param {number} r
     * @param {number} g
     * @param {number} b
     * @returns {string}
     */
    toAMFWithColor(object_name, units, r, g, b) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(object_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(units, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.meshjs_toAMFWithColor(this.__wbg_ptr, ptr0, len0, ptr1, len1, r, g, b);
            deferred3_0 = ret[0];
            deferred3_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * Build a mesh from polygon faces given as flat arrays, in ONE call across the boundary.
     *
     * `coords` holds x,y,z for every face vertex in order; `sizes[i]` is the vertex count of
     * face `i`. Every face gets a flat normal from its own plane (as `PolygonJs.setNewNormal()`
     * gives it) and carries `metadata`, as does the mesh.
     *
     * Equivalent to building one `PolygonJs` per face and calling `fromPolygons()`, which
     * crossed into WASM ~10 times per face (a Point3Js, Vector3Js and VertexJs per corner,
     * the polygon, its normal): for a revolve that was most of its running time.
     *
     * A face of fewer than 3 vertices is skipped. Errors when `sizes` does not account for
     * exactly all of `coords`.
     * @param {Float64Array} coords
     * @param {Uint32Array} sizes
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static fromFlatPolygons(coords, sizes, metadata) {
        const ptr0 = passArrayF64ToWasm0(coords, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_fromFlatPolygons(ptr0, len0, ptr1, len1, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return MeshJs.__wrap(ret[0]);
    }
    /**
     * Create a mesh from pre-sampled SDF values on a regular grid.
     *
     * `values` must be laid out as `[z * res_y * res_x + y * res_x + x, ...]`.
     * `iso_value` is the isosurface threshold (typically `0.0`).
     * @param {Float64Array} values
     * @param {number} res_x
     * @param {number} res_y
     * @param {number} res_z
     * @param {number} min_x
     * @param {number} min_y
     * @param {number} min_z
     * @param {number} max_x
     * @param {number} max_y
     * @param {number} max_z
     * @param {number} iso_value
     * @returns {MeshJs}
     */
    static fromSdfValues(values, res_x, res_y, res_z, min_x, min_y, min_z, max_x, max_y, max_z, iso_value) {
        const ret = wasm.meshjs_fromSdfValues(values, res_x, res_y, res_z, min_x, min_y, min_z, max_x, max_y, max_z, iso_value);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} module_
     * @param {number} teeth
     * @param {number} pressure_angle_deg
     * @param {number} clearance
     * @param {number} backlash
     * @param {number} segments_per_flank
     * @param {number} thickness
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static spurGearInvolute(module_, teeth, pressure_angle_deg, clearance, backlash, segments_per_flank, thickness, metadata) {
        const ret = wasm.meshjs_spurGearInvolute(module_, teeth, pressure_angle_deg, clearance, backlash, segments_per_flank, thickness, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * Orthographically project every vertex of this mesh onto a plane.
     *
     * `(ox, oy, oz)` is a point on the plane; `(nx, ny, nz)` is its normal.
     * @param {number} ox
     * @param {number} oy
     * @param {number} oz
     * @param {number} nx
     * @param {number} ny
     * @param {number} nz
     * @returns {MeshJs}
     */
    projectToPlane(ox, oy, oz, nx, ny, nz) {
        const ret = wasm.meshjs_projectToPlane(this.__wbg_ptr, ox, oy, oz, nx, ny, nz);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} levels
     * @returns {MeshJs}
     */
    subdivideTriangles(levels) {
        const ret = wasm.meshjs_subdivideTriangles(this.__wbg_ptr, levels);
        return MeshJs.__wrap(ret);
    }
    /**
     * Minimum absolute distance from any mesh vertex to a plane.
     *
     * `(ox, oy, oz)` is a point on the plane; `(nx, ny, nz)` is its normal.
     * @param {number} ox
     * @param {number} oy
     * @param {number} oz
     * @param {number} nx
     * @param {number} ny
     * @param {number} nz
     * @returns {number}
     */
    distanceToPlane(ox, oy, oz, nx, ny, nz) {
        const ret = wasm.meshjs_distanceToPlane(this.__wbg_ptr, ox, oy, oz, nx, ny, nz);
        return ret;
    }
    /**
     * Hidden-line-project free-standing polylines against a set of solids.
     *
     * This is the entry point for linear shapes — wireframes, centrelines,
     * imported linework — which are part of the drawing but belong to no mesh.
     * They are hidden by the occluders but never occlude anything themselves.
     *
     * - `points` – all polyline vertices, flattened as x,y,z triples.
     * - `counts` – how many *points* each polyline contributes, in order.
     *
     * Occlusion is always solved exactly here. The sampling solver never
     * supported curves at all, so there is no prior behaviour to preserve, and
     * no reason to approximate what can be computed.
     * @param {Float64Array} points
     * @param {Uint32Array} counts
     * @param {number} vx
     * @param {number} vy
     * @param {number} vz
     * @param {number} ox
     * @param {number} oy
     * @param {number} oz
     * @param {number} nx
     * @param {number} ny
     * @param {number} nz
     * @param {MeshJs[]} occluders
     * @returns {EdgeProjectionResultJs}
     */
    static projectPolylines(points, counts, vx, vy, vz, ox, oy, oz, nx, ny, nz, occluders) {
        const ptr0 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayJsValueToWasm0(occluders, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_projectPolylines(ptr0, len0, ptr1, len1, vx, vy, vz, ox, oy, oz, nx, ny, nz, ptr2, len2);
        return EdgeProjectionResultJs.__wrap(ret);
    }
    /**
     * @param {number} m00
     * @param {number} m01
     * @param {number} m02
     * @param {number} m03
     * @param {number} m10
     * @param {number} m11
     * @param {number} m12
     * @param {number} m13
     * @param {number} m20
     * @param {number} m21
     * @param {number} m22
     * @param {number} m23
     * @param {number} m30
     * @param {number} m31
     * @param {number} m32
     * @param {number} m33
     * @returns {MeshJs}
     */
    transformComponents(m00, m01, m02, m03, m10, m11, m12, m13, m20, m21, m22, m23, m30, m31, m32, m33) {
        const ret = wasm.meshjs_transformComponents(this.__wbg_ptr, m00, m01, m02, m03, m10, m11, m12, m13, m20, m21, m22, m23, m30, m31, m32, m33);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} dx
     * @param {number} dy
     * @param {number} dz
     * @returns {MeshJs}
     */
    translateComponents(dx, dy, dz) {
        const ret = wasm.meshjs_translateComponents(this.__wbg_ptr, dx, dy, dz);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {MeshJs} other
     * @returns {number}
     */
    distanceToLegacy(other) {
        _assertClass(other, MeshJs);
        const ret = wasm.meshjs_distanceToLegacy(this.__wbg_ptr, other.__wbg_ptr);
        return ret;
    }
    /**
     * Find intersection points between a raw polyline (array of Point3Js) and this Mesh.
     * Each consecutive pair of points defines a segment tested against the mesh.
     *
     * # Arguments
     * - `points`: Ordered 3D points forming a polyline.
     *
     * # Returns
     * A `Vec<Point3Js>` of 3D intersection points, in polyline order.
     * @param {Point3Js[]} points
     * @returns {Point3Js[]}
     */
    intersectPolyline(points) {
        const ptr0 = passArrayJsValueToWasm0(points, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_intersectPolyline(this.__wbg_ptr, ptr0, len0);
        var v2 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v2;
    }
    /**
     * @param {number} min_quality
     * @returns {MeshJs}
     */
    removePoorTriangles(min_quality) {
        const ret = wasm.meshjs_removePoorTriangles(this.__wbg_ptr, min_quality);
        return MeshJs.__wrap(ret);
    }
    /**
     * Create a triangulated mesh from a planar polygon (flat [x,y,z,...] outer boundary)
     * with interior holes (array of flat [x,y,z,...] arrays).
     *
     * The normal for each vertex is computed from the outer boundary.
     * @param {Float64Array} outer_points
     * @param {Float64Array[]} hole_arrays
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static fromPointsWithHoles(outer_points, hole_arrays, metadata) {
        const ptr0 = passArrayF64ToWasm0(outer_points, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayJsValueToWasm0(hole_arrays, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_fromPointsWithHoles(ptr0, len0, ptr1, len1, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} start_x
     * @param {number} start_y
     * @param {number} start_z
     * @param {number} end_x
     * @param {number} end_y
     * @param {number} end_z
     * @param {number} radius1
     * @param {number} radius2
     * @param {number} segments
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static frustum_ptpComponents(start_x, start_y, start_z, end_x, end_y, end_z, radius1, radius2, segments, metadata) {
        const ret = wasm.meshjs_frustum_ptpComponents(start_x, start_y, start_z, end_x, end_y, end_z, radius1, radius2, segments, metadata);
        return MeshJs.__wrap(ret);
    }
    invalidateBoundingBox() {
        wasm.meshjs_invalidateBoundingBox(this.__wbg_ptr);
    }
    /**
     * Slice at a section plane and return visible/hidden edge projections plus
     * the cut sketch.
     *
     * - `(snx, sny, snz)` / `section_offset` – section plane normal + d offset.
     * - `(vx, vy, vz)` – view direction.
     * - `(ox, oy, oz)` / `(nx, ny, nz)` – projection plane origin + normal.
     * - `feature_angle_deg`, `n_samples`, `occluders` – as in `projectEdges`.
     * @param {number} snx
     * @param {number} sny
     * @param {number} snz
     * @param {number} section_offset
     * @param {number} vx
     * @param {number} vy
     * @param {number} vz
     * @param {number} ox
     * @param {number} oy
     * @param {number} oz
     * @param {number} nx
     * @param {number} ny
     * @param {number} nz
     * @param {number} feature_angle_deg
     * @param {number} n_samples
     * @param {MeshJs[]} occluders
     * @param {string | null} [strategy]
     * @returns {SectionElevationResultJs}
     */
    projectEdgesSection(snx, sny, snz, section_offset, vx, vy, vz, ox, oy, oz, nx, ny, nz, feature_angle_deg, n_samples, occluders, strategy) {
        const ptr0 = passArrayJsValueToWasm0(occluders, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        var ptr1 = isLikeNone(strategy) ? 0 : passStringToWasm0(strategy, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len1 = WASM_VECTOR_LEN;
        const ret = wasm.meshjs_projectEdgesSection(this.__wbg_ptr, snx, sny, snz, section_offset, vx, vy, vz, ox, oy, oz, nx, ny, nz, feature_angle_deg, n_samples, ptr0, len0, ptr1, len1);
        return SectionElevationResultJs.__wrap(ret);
    }
    /**
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {boolean}
     */
    containsVertexComponents(x, y, z) {
        const ret = wasm.meshjs_containsVertexComponents(this.__wbg_ptr, x, y, z);
        return ret !== 0;
    }
    /**
     * Batch first-hit incidence test.
     *
     * `origins` — flat `Float64Array` with 3×N floats; `dx, dy, dz` — shared ray direction.
     *
     * Returns a `Float32Array` of length N: `-1` = the ray hits nothing, otherwise the
     * cosine of the angle between the ray and the normal of the surface it hits first
     * (0 grazing … 1 head-on). The BVH is built once per mesh and reused across calls,
     * so calling this once per sun position is cheap.
     * @param {Float64Array} origins
     * @param {number} dx
     * @param {number} dy
     * @param {number} dz
     * @param {number} max_dist
     * @returns {Float32Array}
     */
    raycastBatchIncidence(origins, dx, dy, dz, max_dist) {
        const ret = wasm.meshjs_raycastBatchIncidence(this.__wbg_ptr, origins, dx, dy, dz, max_dist);
        return ret;
    }
    /**
     * @param {any} needle
     * @returns {MeshJs}
     */
    filterPolygonsByMetadata(needle) {
        const ret = wasm.meshjs_filterPolygonsByMetadata(this.__wbg_ptr, needle);
        return MeshJs.__wrap(ret);
    }
    /**
     * Batch first-hit visibility test.
     *
     * `origins` — flat `Float64Array` with 3×N floats (x₀,y₀,z₀, x₁,y₁,z₁, …).
     * `dx, dy, dz` — shared ray direction (need not be normalised).
     * `max_dist` — maximum hit distance.
     *
     * Returns a `Uint8Array` of length N: `1` = ray hit something (occluded),
     * `0` = no hit (visible).
     *
     * This is the batch companion to `raycastFirst` for the TypeScript HLR pipeline:
     * it builds the BVH once and does all raycasts inside Rust, eliminating N
     * JS→WASM round-trips.
     * @param {Float64Array} origins
     * @param {number} dx
     * @param {number} dy
     * @param {number} dz
     * @param {number} max_dist
     * @returns {Uint8Array}
     */
    raycastBatchVisibility(origins, dx, dy, dz, max_dist) {
        const ret = wasm.meshjs_raycastBatchVisibility(this.__wbg_ptr, origins, dx, dy, dz, max_dist);
        return ret;
    }
    /**
     * @param {number} count
     * @param {number} dx
     * @param {number} dy
     * @param {number} dz
     * @param {number} spacing
     * @returns {MeshJs}
     */
    distributeLinearComponents(count, dx, dy, dz, spacing) {
        const ret = wasm.meshjs_distributeLinearComponents(this.__wbg_ptr, count, dx, dy, dz, spacing);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {number} length
     * @param {number} revolve_segments
     * @param {number} outline_segments
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static egg(width, length, revolve_segments, outline_segments, metadata) {
        const ret = wasm.meshjs_egg(width, length, revolve_segments, outline_segments, metadata);
        return MeshJs.__wrap(ret);
    }
    constructor() {
        const ret = wasm.meshjs_new();
        this.__wbg_ptr = ret >>> 0;
        MeshJsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {MeshJs} other
     * @returns {MeshJs}
     */
    xor(other) {
        _assertClass(other, MeshJs);
        const ret = wasm.meshjs_xor(this.__wbg_ptr, other.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * Surface area: the sum of the areas of all polygons.
     * @returns {number}
     */
    area() {
        const ret = wasm.meshjs_area(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} size
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static cube(size, metadata) {
        const ret = wasm.meshjs_cube(size, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {Point3Js} start
     * @param {Vector3Js} direction
     * @param {number} segments
     * @param {boolean} orientation
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static arrow(start, direction, segments, orientation, metadata) {
        _assertClass(start, Point3Js);
        _assertClass(direction, Vector3Js);
        const ret = wasm.meshjs_arrow(start.__wbg_ptr, direction.__wbg_ptr, segments, orientation, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @returns {MeshJs}
     */
    clone() {
        const ret = wasm.meshjs_clone(this.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @returns {MeshJs}
     */
    float() {
        const ret = wasm.meshjs_float(this.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} sx
     * @param {number} sy
     * @param {number} sz
     * @returns {MeshJs}
     */
    scale(sx, sy, sz) {
        const ret = wasm.meshjs_scale(this.__wbg_ptr, sx, sy, sz);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {PlaneJs} plane
     * @returns {SketchJs}
     */
    slice(plane) {
        _assertClass(plane, PlaneJs);
        const ret = wasm.meshjs_slice(this.__wbg_ptr, plane.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} major_r
     * @param {number} minor_r
     * @param {number} segments_major
     * @param {number} segments_minor
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static torus(major_r, minor_r, segments_major, segments_minor, metadata) {
        const ret = wasm.meshjs_torus(major_r, minor_r, segments_major, segments_minor, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {MeshJs} other
     * @returns {MeshJs}
     */
    union(other) {
        _assertClass(other, MeshJs);
        const ret = wasm.meshjs_union(this.__wbg_ptr, other.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @returns {MeshJs}
     */
    center() {
        const ret = wasm.meshjs_center(this.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {number} length
     * @param {number} height
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static cuboid(width, length, height, metadata) {
        const ret = wasm.meshjs_cuboid(width, length, height, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} resolution
     * @param {number} scale
     * @param {number} iso_value
     * @param {any} metadata
     * @returns {MeshJs}
     */
    gyroid(resolution, scale, iso_value, metadata) {
        const ret = wasm.meshjs_gyroid(this.__wbg_ptr, resolution, scale, iso_value, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {PlaneJs} plane
     * @returns {MeshJs}
     */
    mirror(plane) {
        _assertClass(plane, PlaneJs);
        const ret = wasm.meshjs_mirror(this.__wbg_ptr, plane.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} rx
     * @param {number} ry
     * @param {number} rz
     * @returns {MeshJs}
     */
    rotate(rx, ry, rz) {
        const ret = wasm.meshjs_rotate(this.__wbg_ptr, rx, ry, rz);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} radius
     * @param {number} segments_u
     * @param {number} segments_v
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static sphere(radius, segments_u, segments_v, metadata) {
        const ret = wasm.meshjs_sphere(radius, segments_u, segments_v, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {string} object_name
     * @param {string} units
     * @returns {string}
     */
    toAMF(object_name, units) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(object_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(units, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.meshjs_toAMF(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            deferred3_0 = ret[0];
            deferred3_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * @returns {SketchJs}
     */
    flatten() {
        const ret = wasm.meshjs_flatten(this.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} radius1
     * @param {number} radius2
     * @param {number} height
     * @param {number} segments
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static frustum(radius1, radius2, height, segments, metadata) {
        const ret = wasm.meshjs_frustum(radius1, radius2, height, segments, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * Test whether this mesh physically overlaps another (BVH-accelerated).
     * @param {MeshJs} other
     * @returns {boolean}
     */
    hits(other) {
        _assertClass(other, MeshJs);
        const ret = wasm.meshjs_hits(this.__wbg_ptr, other.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Return triangle indices (u32).
     * @returns {Uint32Array}
     */
    indices() {
        const ret = wasm.meshjs_indices(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {MeshJs}
     */
    inverse() {
        const ret = wasm.meshjs_inverse(this.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * Return an interleaved array of vertex normals (nx,ny,nz)*.
     * @returns {Float64Array}
     */
    normals() {
        const ret = wasm.meshjs_normals(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {string} object_name
     * @param {string} up_axis
     * @returns {string}
     */
    toGLTF(object_name, up_axis) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(object_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(up_axis, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.meshjs_toGLTF(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            deferred3_0 = ret[0];
            deferred3_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * @param {number} radius
     * @param {number} height
     * @param {number} segments
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static cylinder(radius, height, segments, metadata) {
        const ret = wasm.meshjs_cylinder(radius, height, segments, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * +MESHUP
     * @returns {PolygonJs[]}
     */
    polygons() {
        const ret = wasm.meshjs_polygons(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @param {number} width
     * @param {number} length
     * @param {number} revolve_segments
     * @param {number} shape_segments
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static teardrop(width, length, revolve_segments, shape_segments, metadata) {
        const ret = wasm.meshjs_teardrop(width, length, revolve_segments, shape_segments, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @returns {any}
     */
    vertices() {
        const ret = wasm.meshjs_vertices(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} rx
     * @param {number} ry
     * @param {number} rz
     * @param {number} segments
     * @param {number} stacks
     * @param {any} metadata
     * @returns {MeshJs}
     */
    static ellipsoid(rx, ry, rz, segments, stacks, metadata) {
        const ret = wasm.meshjs_ellipsoid(rx, ry, rz, segments, stacks, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * Return an interleaved array of vertex positions (x,y,z)*.
     * @returns {Float64Array}
     */
    positions() {
        const ret = wasm.meshjs_positions(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} resolution
     * @param {number} scale
     * @param {number} iso_value
     * @param {any} metadata
     * @returns {MeshJs}
     */
    schwarzD(resolution, scale, iso_value, metadata) {
        const ret = wasm.meshjs_schwarzD(this.__wbg_ptr, resolution, scale, iso_value, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} resolution
     * @param {number} scale
     * @param {number} iso_value
     * @param {any} metadata
     * @returns {MeshJs}
     */
    schwarzP(resolution, scale, iso_value, metadata) {
        const ret = wasm.meshjs_schwarzP(this.__wbg_ptr, resolution, scale, iso_value, metadata);
        return MeshJs.__wrap(ret);
    }
    /**
     * Convert a mesh to arrays of positions, normals, and indices
     * @returns {object}
     */
    toArrays() {
        const ret = wasm.meshjs_toArrays(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Matrix4Js} mat
     * @returns {MeshJs}
     */
    transform(mat) {
        _assertClass(mat, Matrix4Js);
        const ret = wasm.meshjs_transform(this.__wbg_ptr, mat.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {Vector3Js} offset
     * @returns {MeshJs}
     */
    translate(offset) {
        _assertClass(offset, Vector3Js);
        const ret = wasm.meshjs_translate(this.__wbg_ptr, offset.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
}
if (Symbol.dispose) MeshJs.prototype[Symbol.dispose] = MeshJs.prototype.free;

export class PlaneJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(PlaneJs.prototype);
        obj.__wbg_ptr = ptr;
        PlaneJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PlaneJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_planejs_free(ptr, 0);
    }
    /**
     * @param {Vector3Js} normal
     * @param {number} offset
     * @returns {PlaneJs}
     */
    static fromNormal(normal, offset) {
        _assertClass(normal, Vector3Js);
        const ret = wasm.planejs_fromNormal(normal.__wbg_ptr, offset);
        return PlaneJs.__wrap(ret);
    }
    /**
     * @param {Point3Js} a
     * @param {Point3Js} b
     * @param {Point3Js} c
     * @returns {PlaneJs}
     */
    static fromPoints(a, b, c) {
        _assertClass(a, Point3Js);
        _assertClass(b, Point3Js);
        _assertClass(c, Point3Js);
        const ret = wasm.planejs_fromPoints(a.__wbg_ptr, b.__wbg_ptr, c.__wbg_ptr);
        return PlaneJs.__wrap(ret);
    }
    /**
     * @param {PlaneJs} other
     * @returns {number}
     */
    orientPlane(other) {
        _assertClass(other, PlaneJs);
        const ret = wasm.planejs_orientPlane(this.__wbg_ptr, other.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Point3Js} p
     * @returns {number}
     */
    orientPoint(p) {
        _assertClass(p, Point3Js);
        const ret = wasm.planejs_orientPoint(this.__wbg_ptr, p.__wbg_ptr);
        return ret;
    }
    /**
     * @param {VertexJs[]} vertices
     * @returns {PlaneJs}
     */
    static FromVertices(vertices) {
        const ptr0 = passArrayJsValueToWasm0(vertices, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.planejs_FromVertices(ptr0, len0);
        return PlaneJs.__wrap(ret);
    }
    /**
     * @param {number} ax
     * @param {number} ay
     * @param {number} az
     * @param {number} bx
     * @param {number} by
     * @param {number} bz
     * @param {number} cx
     * @param {number} cy
     * @param {number} cz
     * @returns {PlaneJs}
     */
    static FromComponents(ax, ay, az, bx, by, bz, cx, cy, cz) {
        const ret = wasm.planejs_FromComponents(ax, ay, az, bx, by, bz, cx, cy, cz);
        return PlaneJs.__wrap(ret);
    }
    /**
     * @returns {any}
     */
    toXYTransform() {
        const ret = wasm.planejs_toXYTransform(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {PolygonJs} polygon_js
     * @returns {number}
     */
    classifyPolygon(polygon_js) {
        _assertClass(polygon_js, PolygonJs);
        const ret = wasm.planejs_classifyPolygon(this.__wbg_ptr, polygon_js.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} nx
     * @param {number} ny
     * @param {number} nz
     * @param {number} offset
     * @returns {PlaneJs}
     */
    static fromNormalComponents(nx, ny, nz, offset) {
        const ret = wasm.planejs_fromNormalComponents(nx, ny, nz, offset);
        return PlaneJs.__wrap(ret);
    }
    /**
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {number}
     */
    orientPointComponents(x, y, z) {
        const ret = wasm.planejs_orientPointComponents(this.__wbg_ptr, x, y, z);
        return ret;
    }
    /**
     * @param {VertexJs[]} vertices
     */
    constructor(vertices) {
        const ptr0 = passArrayJsValueToWasm0(vertices, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.planejs_FromVertices(ptr0, len0);
        this.__wbg_ptr = ret >>> 0;
        PlaneJsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    flip() {
        wasm.planejs_flip(this.__wbg_ptr);
    }
    /**
     * @returns {Vector3Js}
     */
    normal() {
        const ret = wasm.planejs_normal(this.__wbg_ptr);
        return Vector3Js.__wrap(ret);
    }
    /**
     * @returns {number}
     */
    offset() {
        const ret = wasm.planejs_offset(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Point3Js[]}
     */
    points() {
        const ret = wasm.planejs_points(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) PlaneJs.prototype[Symbol.dispose] = PlaneJs.prototype.free;

export class Point3Js {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Point3Js.prototype);
        obj.__wbg_ptr = ptr;
        Point3JsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    static __unwrap(jsValue) {
        if (!(jsValue instanceof Point3Js)) {
            return 0;
        }
        return jsValue.__destroy_into_raw();
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        Point3JsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_point3js_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    toString() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.point3js_toString(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get x() {
        const ret = wasm.closestpointresultjs_point_x(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get y() {
        const ret = wasm.closestpointresultjs_point_y(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get z() {
        const ret = wasm.closestpointresultjs_point_z(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} x
     * @param {number} y
     * @param {number} z
     */
    constructor(x, y, z) {
        const ret = wasm.point3js_new(x, y, z);
        this.__wbg_ptr = ret >>> 0;
        Point3JsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
}
if (Symbol.dispose) Point3Js.prototype[Symbol.dispose] = Point3Js.prototype.free;

export class PolygonJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(PolygonJs.prototype);
        obj.__wbg_ptr = ptr;
        PolygonJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    static __unwrap(jsValue) {
        if (!(jsValue instanceof PolygonJs)) {
            return 0;
        }
        return jsValue.__destroy_into_raw();
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PolygonJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_polygonjs_free(ptr, 0);
    }
    /**
     * Number of holes.
     * @returns {number}
     */
    holeCount() {
        const ret = wasm.polygonjs_holeCount(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Triangulate this polygon into a list of triangular polygons.
     *
     * Returns `PolygonJs[]`, each of which is a triangle.
     * @returns {PolygonJs[]}
     */
    triangulate() {
        const ret = wasm.polygonjs_triangulate(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Axis-aligned bounding box of this polygon as `{ min: Point3Js, max: Point3Js }`.
     * @returns {any}
     */
    boundingBox() {
        const ret = wasm.polygonjs_boundingBox(this.__wbg_ptr);
        return ret;
    }
    /**
     * Set metadata from any JSON-serializable JS value.
     * @param {any} metadata
     */
    setMetadata(metadata) {
        wasm.polygonjs_setMetadata(this.__wbg_ptr, metadata);
    }
    /**
     * Construct from vertices (same as constructor, but named).
     * @param {VertexJs[]} vertices
     * @param {any} metadata
     * @returns {PolygonJs}
     */
    static fromVertices(vertices, metadata) {
        const ptr0 = passArrayJsValueToWasm0(vertices, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.polygonjs_fromVertices(ptr0, len0, metadata);
        return PolygonJs.__wrap(ret);
    }
    /**
     * Recompute and assign a new flat normal to all vertices.
     */
    setNewNormal() {
        wasm.polygonjs_setNewNormal(this.__wbg_ptr);
    }
    /**
     * Subdivide this polygon's triangles, returning the refined triangular polygons.
     *
     * If `levels` is 0, returns a single-element array containing this polygon.
     * @param {number} levels
     * @returns {PolygonJs[]}
     */
    subdivideTriangles(levels) {
        const ret = wasm.polygonjs_subdivideTriangles(this.__wbg_ptr, levels);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Recalculate a normal from all vertices and return it.
     * @returns {Vector3Js}
     */
    calculateNewNormal() {
        const ret = wasm.polygonjs_calculateNewNormal(this.__wbg_ptr);
        return Vector3Js.__wrap(ret);
    }
    /**
     * Construct a polygon from a list of vertices and optional metadata.
     *
     * Metadata may be any JSON-serializable value; it is stored as a JSON string
     * in the underlying Rust `Polygon<String>`.
     * @param {VertexJs[]} vertices
     * @param {any} metadata
     */
    constructor(vertices, metadata) {
        const ptr0 = passArrayJsValueToWasm0(vertices, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.polygonjs_new(ptr0, len0, metadata);
        this.__wbg_ptr = ret >>> 0;
        PolygonJsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Flip winding order and vertex normals in place.
     */
    flip() {
        wasm.polygonjs_flip(this.__wbg_ptr);
    }
    /**
     * Get the holes as an array of `VertexJs[][]`.
     * @returns {any}
     */
    holes() {
        const ret = wasm.polygonjs_holes(this.__wbg_ptr);
        return ret;
    }
    /**
     * Get the polygon's plane as a `PlaneJs`.
     * @returns {PlaneJs}
     */
    plane() {
        const ret = wasm.polygonjs_plane(this.__wbg_ptr);
        return PlaneJs.__wrap(ret);
    }
    /**
     * Add a hole defined by vertices.
     * @param {VertexJs[]} hole_vertices
     */
    addHole(hole_vertices) {
        const ptr0 = passArrayJsValueToWasm0(hole_vertices, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.polygonjs_addHole(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * Get metadata as a JSON string, or `null` if none.
     * @returns {string | undefined}
     */
    metadata() {
        const ret = wasm.polygonjs_metadata(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Flatten all vertices to a single Float64 array:
     * `[x, y, z, nx, ny, nz, x, y, z, nx, ny, nz, ...]`
     * @returns {Float64Array}
     */
    toArray() {
        const ret = wasm.polygonjs_toArray(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * Get the vertices as `VertexJs[]`.
     * @returns {any}
     */
    vertices() {
        const ret = wasm.polygonjs_vertices(this.__wbg_ptr);
        return ret;
    }
    /**
     * Returns `true` if this polygon has interior holes.
     * @returns {boolean}
     */
    hasHoles() {
        const ret = wasm.polygonjs_hasHoles(this.__wbg_ptr);
        return ret !== 0;
    }
}
if (Symbol.dispose) PolygonJs.prototype[Symbol.dispose] = PolygonJs.prototype.free;

/**
 * Result of a BVH-accelerated first-hit raycast returned to JavaScript.
 */
export class RaycastHitJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(RaycastHitJs.prototype);
        obj.__wbg_ptr = ptr;
        RaycastHitJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RaycastHitJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_raycasthitjs_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get triangleIndex() {
        const ret = wasm.raycasthitjs_triangle_index(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get pointX() {
        const ret = wasm.closestpointresultjs_point_x(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get pointY() {
        const ret = wasm.closestpointresultjs_point_y(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get pointZ() {
        const ret = wasm.closestpointresultjs_point_z(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get distance() {
        const ret = wasm.closestpointresultjs_distance(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get normalX() {
        const ret = wasm.closestpointresultjs_normal_x(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get normalY() {
        const ret = wasm.closestpointresultjs_normal_y(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get normalZ() {
        const ret = wasm.closestpointresultjs_normal_z(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) RaycastHitJs.prototype[Symbol.dispose] = RaycastHitJs.prototype.free;

/**
 * SDF sample result returned to JavaScript.
 */
export class SdfSampleJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(SdfSampleJs.prototype);
        obj.__wbg_ptr = ptr;
        SdfSampleJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SdfSampleJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_sdfsamplejs_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get distance() {
        const ret = wasm.closestpointresultjs_point_x(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get closestX() {
        const ret = wasm.closestpointresultjs_point_y(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get closestY() {
        const ret = wasm.closestpointresultjs_point_z(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get closestZ() {
        const ret = wasm.closestpointresultjs_normal_x(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {boolean}
     */
    get isInside() {
        const ret = wasm.sdfsamplejs_is_inside(this.__wbg_ptr);
        return ret !== 0;
    }
}
if (Symbol.dispose) SdfSampleJs.prototype[Symbol.dispose] = SdfSampleJs.prototype.free;

/**
 * Section-elevation result (cut sketch + visible/hidden edge polylines).
 */
export class SectionElevationResultJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(SectionElevationResultJs.prototype);
        obj.__wbg_ptr = ptr;
        SectionElevationResultJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SectionElevationResultJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_sectionelevationresultjs_free(ptr, 0);
    }
    /**
     * @returns {SketchJs}
     */
    cutSketch() {
        const ret = wasm.sectionelevationresultjs_cutSketch(this.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * Indices into `visiblePolylines()` forming the outer silhouette contour.
     * @returns {Uint32Array}
     */
    silhouetteIndices() {
        const ret = wasm.sectionelevationresultjs_silhouetteIndices(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {any}
     */
    hiddenPolylines() {
        const ret = wasm.sectionelevationresultjs_hiddenPolylines(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {any}
     */
    visiblePolylines() {
        const ret = wasm.sectionelevationresultjs_visiblePolylines(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) SectionElevationResultJs.prototype[Symbol.dispose] = SectionElevationResultJs.prototype.free;

export class SketchJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(SketchJs.prototype);
        obj.__wbg_ptr = ptr;
        SketchJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SketchJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_sketchjs_free(ptr, 0);
    }
    /**
     * @param {SketchJs} other
     * @returns {SketchJs}
     */
    difference(other) {
        _assertClass(other, SketchJs);
        const ret = wasm.sketchjs_difference(this.__wbg_ptr, other.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} a
     * @param {number} b
     * @param {number} m
     * @param {number} n1
     * @param {number} n2
     * @param {number} n3
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static supershape(a, b, m, n1, n2, n3, segments, metadata) {
        const ret = wasm.sketchjs_supershape(a, b, m, n1, n2, n3, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @returns {SketchJs}
     */
    renormalize() {
        const ret = wasm.sketchjs_renormalize(this.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @returns {any}
     */
    boundingBox() {
        const ret = wasm.sketchjs_boundingBox(this.__wbg_ptr);
        return ret;
    }
    /**
     * Build a 2-D Sketch from **single-stroke line text** using a Hershey `.jhf`
     * font. Each glyph stroke becomes an open `LineString` (ideal for CNC
     * engraving / pen plotting). `offset_code` is the Unicode code point mapped
     * to the font's first record (32 = ASCII space for the standard fonts).
     *
     * See `Sketch::from_hershey_str`.
     * @param {string} text
     * @param {string} jhf
     * @param {number} size
     * @param {number} offset_code
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static fromHershey(text, jhf, size, offset_code, metadata) {
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(jhf, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.sketchjs_fromHershey(ptr0, len0, ptr1, len1, size, offset_code, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {SketchJs} other
     * @returns {SketchJs}
     */
    intersection(other) {
        _assertClass(other, SketchJs);
        const ret = wasm.sketchjs_intersection(this.__wbg_ptr, other.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} sides
     * @param {number} radius
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static regularNGon(sides, radius, metadata) {
        const ret = wasm.sketchjs_regularNGon(sides, radius, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} max_camber
     * @param {number} camber_position
     * @param {number} thickness
     * @param {number} chord
     * @param {number} samples
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static airfoilNACA4(max_camber, camber_position, thickness, chord, samples, metadata) {
        const ret = wasm.sketchjs_airfoilNACA4(max_camber, camber_position, thickness, chord, samples, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * Fill this sketch with a Hilbert-curve path of the given recursion `order`.
     *
     * Unrelated to offsetting — this used to sit behind the `offset` feature gate by
     * accident, which kept it out of builds that did not enable geo-buf.
     * @param {number} order
     * @param {number} padding
     * @returns {SketchJs}
     */
    hilbertCurve(order, padding) {
        const ret = wasm.sketchjs_hilbertCurve(this.__wbg_ptr, order, padding);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} module_
     * @param {number} teeth
     * @param {number} pressure_angle_deg
     * @param {number} clearance
     * @param {number} backlash
     * @param {number} segments_per_flank
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static involuteGear(module_, teeth, pressure_angle_deg, clearance, backlash, segments_per_flank, metadata) {
        const ret = wasm.sketchjs_involuteGear(module_, teeth, pressure_angle_deg, clearance, backlash, segments_per_flank, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * Return a human-readable summary of every ring coordinate in the
     * underlying `geo::GeometryCollection`.  Useful for debugging sketch
     * content from TypeScript without having to read raw buffers.
     *
     * Example output:
     * ```
     * Geometry[0] Polygon
     *   exterior (6 pts): [0.00,0.00] [1.00,0.00] ...
     *   hole[0]   (5 pts): [0.25,0.25] ...
     * Geometry[1] LineString
     *   (3 pts): [0.00,0.00] [5.00,5.00] ...
     * ```
     * @returns {string}
     */
    debugGeometry() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.sketchjs_debugGeometry(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @param {Vector3Js} dir
     * @returns {MeshJs}
     */
    extrudeVector(dir) {
        _assertClass(dir, Vector3Js);
        const ret = wasm.sketchjs_extrudeVector(this.__wbg_ptr, dir.__wbg_ptr);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {number} height
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static rightTriangle(width, height, metadata) {
        const ret = wasm.sketchjs_rightTriangle(width, height, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * The sketch swept along a curve, on the curve's own frames.
     * @param {Curve3DJs} path
     * @returns {MeshJs}
     */
    sweepOnCurve(path) {
        _assertClass(path, Curve3DJs);
        const ret = wasm.sketchjs_sweepOnCurve(this.__wbg_ptr, path.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return MeshJs.__wrap(ret[0]);
    }
    /**
     * @returns {string}
     */
    toMultiPolygon() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.sketchjs_toMultiPolygon(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @param {number} radius
     * @param {number} segments
     * @param {number} flat_dist
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static circleWithFlat(radius, segments, flat_dist, metadata) {
        const ret = wasm.sketchjs_circleWithFlat(radius, segments, flat_dist, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {number} height
     * @param {number} corner_radius
     * @param {number} corner_segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static roundedRectangle(width, height, corner_radius, corner_segments, metadata) {
        const ret = wasm.sketchjs_roundedRectangle(width, height, corner_radius, corner_segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} radius
     * @param {number} segments
     * @param {number} key_width
     * @param {number} key_depth
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static circleWithKeyway(radius, segments, key_width, key_depth, metadata) {
        const ret = wasm.sketchjs_circleWithKeyway(radius, segments, key_width, key_depth, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} m00
     * @param {number} m01
     * @param {number} m02
     * @param {number} m03
     * @param {number} m10
     * @param {number} m11
     * @param {number} m12
     * @param {number} m13
     * @param {number} m20
     * @param {number} m21
     * @param {number} m22
     * @param {number} m23
     * @param {number} m30
     * @param {number} m31
     * @param {number} m32
     * @param {number} m33
     * @returns {SketchJs}
     */
    transformComponents(m00, m01, m02, m03, m10, m11, m12, m13, m20, m21, m22, m23, m30, m31, m32, m33) {
        const ret = wasm.sketchjs_transformComponents(this.__wbg_ptr, m00, m01, m02, m03, m10, m11, m12, m13, m20, m21, m22, m23, m30, m31, m32, m33);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} dx
     * @param {number} dy
     * @param {number} dz
     * @returns {SketchJs}
     */
    translateComponents(dx, dy, dz) {
        const ret = wasm.sketchjs_translateComponents(this.__wbg_ptr, dx, dy, dz);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} radius
     * @param {number} segments
     * @param {number} flat_dist
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static circleWithTwoFlats(radius, segments, flat_dist, metadata) {
        const ret = wasm.sketchjs_circleWithTwoFlats(radius, segments, flat_dist, metadata);
        return SketchJs.__wrap(ret);
    }
    invalidateBoundingBox() {
        wasm.sketchjs_invalidateBoundingBox(this.__wbg_ptr);
    }
    /**
     * @param {number} dx
     * @param {number} dy
     * @param {number} dz
     * @returns {MeshJs}
     */
    extrudeVectorComponents(dx, dy, dz) {
        const ret = wasm.sketchjs_extrudeVectorComponents(this.__wbg_ptr, dx, dy, dz);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {number} length
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static egg(width, length, segments, metadata) {
        const ret = wasm.sketchjs_egg(width, length, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    constructor() {
        const ret = wasm.sketchjs_new();
        this.__wbg_ptr = ret >>> 0;
        SketchJsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {SketchJs} other
     * @returns {SketchJs}
     */
    xor(other) {
        _assertClass(other, SketchJs);
        const ret = wasm.sketchjs_xor(this.__wbg_ptr, other.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} id
     * @param {number} thickness
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static ring(id, thickness, segments, metadata) {
        const ret = wasm.sketchjs_ring(id, thickness, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} num_points
     * @param {number} outer_radius
     * @param {number} inner_radius
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static star(num_points, outer_radius, inner_radius, metadata) {
        const ret = wasm.sketchjs_star(num_points, outer_radius, inner_radius, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * Build a 2-D Sketch from **outline (filled) text** using a TrueType/OpenType
     * font. Each glyph becomes closed `Polygon`(s) with holes for counters (the
     * hole in `O`, `e`, `A`, …), plus open `LineString`s for any open contours.
     * `scale` is the desired point size; glyphs are laid out with the font's own
     * horizontal advance metrics. Extrude the result for solid 3-D text.
     *
     * See `Sketch::text`.
     * @param {string} text
     * @param {Uint8Array} font_data
     * @param {number} scale
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static text(text, font_data, scale, metadata) {
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(font_data, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.sketchjs_text(ptr0, len0, ptr1, len1, scale, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} shaft_length
     * @param {number} shaft_width
     * @param {number} head_length
     * @param {number} head_width
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static arrow(shaft_length, shaft_width, head_length, head_width, metadata) {
        const ret = wasm.sketchjs_arrow(shaft_length, shaft_width, head_length, head_width, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {number} height
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static heart(width, height, segments, metadata) {
        const ret = wasm.sketchjs_heart(width, height, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * Typed accessor for ring geometry. Returns
     * `Array<{ points: Float64Array([x0,y0,x1,y1,...]), closed: boolean }>`.
     * Polygon exteriors and holes are emitted as separate `closed: true`
     * rings; LineStrings / Lines come back as `closed: false`.
     * @returns {any}
     */
    rings() {
        const ret = wasm.sketchjs_rings(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} sx
     * @param {number} sy
     * @param {number} sz
     * @returns {SketchJs}
     */
    scale(sx, sy, sz) {
        const ret = wasm.sketchjs_scale(this.__wbg_ptr, sx, sy, sz);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {Point3Js[]} path
     * @returns {MeshJs}
     */
    sweep(path) {
        const ptr0 = passArrayJsValueToWasm0(path, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.sketchjs_sweep(this.__wbg_ptr, ptr0, len0);
        return MeshJs.__wrap(ret);
    }
    /**
     * @param {SketchJs} other
     * @returns {SketchJs}
     */
    union(other) {
        _assertClass(other, SketchJs);
        const ret = wasm.sketchjs_union(this.__wbg_ptr, other.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {any} control
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static bezier(control, segments, metadata) {
        const ret = wasm.sketchjs_bezier(control, segments, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return SketchJs.__wrap(ret[0]);
    }
    /**
     * @returns {SketchJs}
     */
    center() {
        const ret = wasm.sketchjs_center(this.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} radius
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static circle(radius, segments, metadata) {
        const ret = wasm.sketchjs_circle(radius, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} rx
     * @param {number} ry
     * @param {number} rz
     * @returns {SketchJs}
     */
    rotate(rx, ry, rz) {
        const ret = wasm.sketchjs_rotate(this.__wbg_ptr, rx, ry, rz);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static square(width, metadata) {
        const ret = wasm.sketchjs_square(width, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @returns {string}
     */
    toSVG() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.sketchjs_toSVG(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @param {any} control
     * @param {number} p
     * @param {number} segments_per_span
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static bspline(control, p, segments_per_span, metadata) {
        const ret = wasm.sketchjs_bspline(control, p, segments_per_span, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return SketchJs.__wrap(ret[0]);
    }
    /**
     * @param {number} width
     * @param {number} height
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static ellipse(width, height, segments, metadata) {
        const ret = wasm.sketchjs_ellipse(width, height, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} height
     * @returns {MeshJs}
     */
    extrude(height) {
        const ret = wasm.sketchjs_extrude(this.__wbg_ptr, height);
        return MeshJs.__wrap(ret);
    }
    /**
     * @returns {SketchJs}
     */
    inverse() {
        const ret = wasm.sketchjs_inverse(this.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} circle_radius
     * @param {number} handle_width
     * @param {number} handle_height
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static keyhole(circle_radius, handle_width, handle_height, segments, metadata) {
        const ret = wasm.sketchjs_keyhole(circle_radius, handle_width, handle_height, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {any} points
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static polygon(points, metadata) {
        const ret = wasm.sketchjs_polygon(points, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return SketchJs.__wrap(ret[0]);
    }
    /**
     * @param {number} angle_degrees
     * @param {number} segments
     * @returns {MeshJs}
     */
    revolve(angle_degrees, segments) {
        const ret = wasm.sketchjs_revolve(this.__wbg_ptr, angle_degrees, segments);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return MeshJs.__wrap(ret[0]);
    }
    /**
     * @param {number} outer_r
     * @param {number} inner_r
     * @param {number} offset
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static crescent(outer_r, inner_r, offset, segments, metadata) {
        const ret = wasm.sketchjs_crescent(outer_r, inner_r, offset, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {string} geo_json
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static fromGeo(geo_json, metadata) {
        const ptr0 = passStringToWasm0(geo_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.sketchjs_fromGeo(ptr0, len0, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return SketchJs.__wrap(ret[0]);
    }
    /**
     * @param {string} svg_data
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static fromSVG(svg_data, metadata) {
        const ptr0 = passStringToWasm0(svg_data, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.sketchjs_fromSVG(ptr0, len0, metadata);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return SketchJs.__wrap(ret[0]);
    }
    /**
     * @returns {boolean}
     */
    isEmpty() {
        const ret = wasm.sketchjs_isEmpty(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @param {number} sides
     * @param {number} diameter
     * @param {number} circle_segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static reuleaux(sides, diameter, circle_segments, metadata) {
        const ret = wasm.sketchjs_reuleaux(sides, diameter, circle_segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {number} height
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static squircle(width, height, segments, metadata) {
        const ret = wasm.sketchjs_squircle(width, height, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {number} length
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static teardrop(width, length, segments, metadata) {
        const ret = wasm.sketchjs_teardrop(width, length, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {MeshJs} mesh_js
     * @returns {SketchJs}
     */
    static fromMesh(mesh_js) {
        _assertClass(mesh_js, MeshJs);
        const ret = wasm.sketchjs_fromMesh(mesh_js.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} radius
     * @param {number} start_angle_deg
     * @param {number} end_angle_deg
     * @param {number} segments
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static pieSlice(radius, start_angle_deg, end_angle_deg, segments, metadata) {
        const ret = wasm.sketchjs_pieSlice(radius, start_angle_deg, end_angle_deg, segments, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} width
     * @param {number} length
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static rectangle(width, length, metadata) {
        const ret = wasm.sketchjs_rectangle(width, length, metadata);
        return SketchJs.__wrap(ret);
    }
    /**
     * @returns {any}
     */
    toArrays() {
        const ret = wasm.sketchjs_toArrays(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Matrix4Js} mat
     * @returns {SketchJs}
     */
    transform(mat) {
        _assertClass(mat, Matrix4Js);
        const ret = wasm.sketchjs_transform(this.__wbg_ptr, mat.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {Vector3Js} offset
     * @returns {SketchJs}
     */
    translate(offset) {
        _assertClass(offset, Vector3Js);
        const ret = wasm.sketchjs_translate(this.__wbg_ptr, offset.__wbg_ptr);
        return SketchJs.__wrap(ret);
    }
    /**
     * @param {number} top_width
     * @param {number} bottom_width
     * @param {number} height
     * @param {number} top_offset
     * @param {any} metadata
     * @returns {SketchJs}
     */
    static trapezoid(top_width, bottom_width, height, top_offset, metadata) {
        const ret = wasm.sketchjs_trapezoid(top_width, bottom_width, height, top_offset, metadata);
        return SketchJs.__wrap(ret);
    }
}
if (Symbol.dispose) SketchJs.prototype[Symbol.dispose] = SketchJs.prototype.free;

export class Vector3Js {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Vector3Js.prototype);
        obj.__wbg_ptr = ptr;
        Vector3JsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        Vector3JsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_vector3js_free(ptr, 0);
    }
    /**
     * @param {number} tolerance
     * @returns {boolean}
     */
    isOrthogonal(tolerance) {
        const ret = wasm.vector3js_isOrthogonal(this.__wbg_ptr, tolerance);
        return ret !== 0;
    }
    /**
     * Compute the shortest-arc unit quaternion that rotates `self` to align with `other`.
     * Returns a plain JS object `{ w, x, y, z }`.
     * For anti-parallel vectors, a 180° rotation around a perpendicular axis is chosen.
     * @param {Vector3Js} other
     * @returns {any}
     */
    rotationBetween(other) {
        _assertClass(other, Vector3Js);
        const ret = wasm.vector3js_rotationBetween(this.__wbg_ptr, other.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * Rotate this vector by a unit quaternion given as components `(w, x, y, z)`.
     * The quaternion is expected to be unit-length.
     * @param {number} w
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {Vector3Js}
     */
    rotateQuaternion(w, x, y, z) {
        const ret = wasm.vector3js_rotateQuaternion(this.__wbg_ptr, w, x, y, z);
        return Vector3Js.__wrap(ret);
    }
    /**
     * @returns {number}
     */
    get x() {
        const ret = wasm.closestpointresultjs_point_x(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get y() {
        const ret = wasm.closestpointresultjs_point_y(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get z() {
        const ret = wasm.closestpointresultjs_point_z(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Vector3Js}
     */
    abs() {
        const ret = wasm.vector3js_abs(this.__wbg_ptr);
        return Vector3Js.__wrap(ret);
    }
    /**
     * @param {Vector3Js} other
     * @returns {Vector3Js}
     */
    add(other) {
        _assertClass(other, Vector3Js);
        const ret = wasm.vector3js_add(this.__wbg_ptr, other.__wbg_ptr);
        return Vector3Js.__wrap(ret);
    }
    /**
     * @param {Vector3Js} other
     * @returns {number}
     */
    dot(other) {
        _assertClass(other, Vector3Js);
        const ret = wasm.vector3js_dot(this.__wbg_ptr, other.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} x
     * @param {number} y
     * @param {number} z
     */
    constructor(x, y, z) {
        const ret = wasm.point3js_new(x, y, z);
        this.__wbg_ptr = ret >>> 0;
        Vector3JsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {Vector3Js} other
     * @returns {number}
     */
    angle(other) {
        _assertClass(other, Vector3Js);
        const ret = wasm.vector3js_angle(this.__wbg_ptr, other.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Vector3Js} other
     * @returns {Vector3Js}
     */
    cross(other) {
        _assertClass(other, Vector3Js);
        const ret = wasm.vector3js_cross(this.__wbg_ptr, other.__wbg_ptr);
        return Vector3Js.__wrap(ret);
    }
    /**
     * @param {number} factor
     * @returns {Vector3Js}
     */
    scale(factor) {
        const ret = wasm.vector3js_scale(this.__wbg_ptr, factor);
        return Vector3Js.__wrap(ret);
    }
    /**
     * @param {Vector3Js} other
     * @returns {boolean}
     */
    equals(other) {
        _assertClass(other, Vector3Js);
        const ret = wasm.vector3js_equals(this.__wbg_ptr, other.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    length() {
        const ret = wasm.vector3js_length(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Vector3Js} axis
     * @param {number} angle
     * @returns {Vector3Js}
     */
    rotate(axis, angle) {
        _assertClass(axis, Vector3Js);
        const ret = wasm.vector3js_rotate(this.__wbg_ptr, axis.__wbg_ptr, angle);
        return Vector3Js.__wrap(ret);
    }
    /**
     * @returns {Vector3Js}
     */
    reverse() {
        const ret = wasm.vector3js_reverse(this.__wbg_ptr);
        return Vector3Js.__wrap(ret);
    }
    /**
     * @param {Vector3Js} other
     * @returns {Vector3Js}
     */
    subtract(other) {
        _assertClass(other, Vector3Js);
        const ret = wasm.vector3js_subtract(this.__wbg_ptr, other.__wbg_ptr);
        return Vector3Js.__wrap(ret);
    }
    /**
     * @returns {Vector3Js}
     */
    normalize() {
        const ret = wasm.vector3js_normalize(this.__wbg_ptr);
        return Vector3Js.__wrap(ret);
    }
}
if (Symbol.dispose) Vector3Js.prototype[Symbol.dispose] = Vector3Js.prototype.free;

export class VertexJs {
    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(VertexJs.prototype);
        obj.__wbg_ptr = ptr;
        VertexJsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    static __unwrap(jsValue) {
        if (!(jsValue instanceof VertexJs)) {
            return 0;
        }
        return jsValue.__destroy_into_raw();
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        VertexJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_vertexjs_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    toString() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.vertexjs_toString(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {VertexJs}
     */
    static fromComponents(x, y, z) {
        const ret = wasm.vertexjs_fromComponents(x, y, z);
        return VertexJs.__wrap(ret);
    }
    /**
     * @param {Point3Js} position
     * @param {Vector3Js} normal
     * @returns {VertexJs}
     */
    static fromPositionNormal(position, normal) {
        _assertClass(position, Point3Js);
        _assertClass(normal, Vector3Js);
        const ret = wasm.vertexjs_fromPositionNormal(position.__wbg_ptr, normal.__wbg_ptr);
        return VertexJs.__wrap(ret);
    }
    /**
     * @param {Point3Js} position
     * @param {Vector3Js} normal
     */
    constructor(position, normal) {
        _assertClass(position, Point3Js);
        _assertClass(normal, Vector3Js);
        const ret = wasm.vertexjs_new(position.__wbg_ptr, normal.__wbg_ptr);
        this.__wbg_ptr = ret >>> 0;
        VertexJsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {Vector3Js}
     */
    normal() {
        const ret = wasm.vertexjs_normal(this.__wbg_ptr);
        return Vector3Js.__wrap(ret);
    }
    /**
     * @returns {Point3Js}
     */
    position() {
        const ret = wasm.vertexjs_position(this.__wbg_ptr);
        return Point3Js.__wrap(ret);
    }
    /**
     * @returns {Float64Array}
     */
    toArray() {
        const ret = wasm.vertexjs_toArray(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) VertexJs.prototype[Symbol.dispose] = VertexJs.prototype.free;

/**
 * The tessellation profile in force, as `[segmentsPerTurn, chordTolerance, min, max]`.
 * Lets the TypeScript side assert what it actually installed rather than what it sent.
 * @returns {Float64Array}
 */
export function getTessellationQuality() {
    const ret = wasm.getTessellationQuality();
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * Points along a helix as `[x0,y0,z0, x1,...]` (see `sketch::sweep::helix_points`).
 * @param {number} radius
 * @param {number} height
 * @param {number} angle
 * @param {Float64Array} pivot
 * @param {Float64Array} direction
 * @param {boolean} lefthand
 * @param {number | null | undefined} cone_semi_angle
 * @param {number} per_turn
 * @returns {Float64Array}
 */
export function helixPoints(radius, height, angle, pivot, direction, lefthand, cone_semi_angle, per_turn) {
    const ptr0 = passArrayF64ToWasm0(pivot, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(direction, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.helixPoints(radius, height, angle, ptr0, len0, ptr1, len1, lefthand, !isLikeNone(cone_semi_angle), isLikeNone(cone_semi_angle) ? 0 : cone_semi_angle, per_turn);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * Import a DXF drawing into native planar curves.
 *
 * LWPOLYLINE and POLYLINE bulges become real arcs, ARC and CIRCLE are exact rather than
 * sampled, and ELLIPSE, SPLINE and INSERT (resolved against the block table) are read
 * instead of dropped. Entity types with no curve meaning are counted and reported via
 * `warnings`. 2D content only — `MeshJs.fromDXF` still handles 3D.
 * @param {Uint8Array} bytes
 * @returns {CurveImportJs}
 */
export function importDxfCurves(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.importDxfCurves(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return CurveImportJs.__wrap(ret[0]);
}

/**
 * Import a DXF drawing as **flat entity records** — the drawing, not geometry to model with.
 *
 * The counterpart to [`import_dxf_curves`], which answers "what curves are in this file".
 * This one answers "what is in this file at all": every entity keeps its layer, colour,
 * linetype and extrusion, an ARC stays a centre/radius/angles, a polyline keeps its bulges,
 * and INSERTs are left unexpanded against the block table. Interpreting any of it — block
 * expansion, OCS, unit guessing — is the caller's job, which is the point: those are the
 * awkward parts, and they are better iterated on in TypeScript against real files.
 *
 * Returned as a **JSON string**, not through `serde-wasm-bindgen`. That serializer silently
 * drops `#[serde(flatten)]` and internally-tagged enums, both of which `DxfDoc` uses for its
 * entity kinds, so entities arrived as `{}`. `serde_json` + `JSON.parse` keeps them.
 *
 * Coordinates are exactly as the file has them: DXF's Y-up frame, in the file's own units.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function importDxfDocument(bytes) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.importDxfDocument(ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * Import an SVG document into native planar curves. Lines, circular arcs and Béziers are
 * all kept exact — a `C` command arrives as a `CubicBezier2` span, not as chords.
 * Unsupported path commands (elliptical arcs with rx ≠ ry) are skipped and surfaced via
 * `warnings`. Coordinates are SVG-space (y-down) at z = 0.
 * @param {string} doc
 * @returns {CurveImportJs}
 */
export function importSvgCurves(doc) {
    const ptr0 = passStringToWasm0(doc, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.importSvgCurves(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return CurveImportJs.__wrap(ret[0]);
}

export function init_panic_hook() {
    wasm.init_panic_hook();
}

/**
 * Install the tessellation profile every default-quality sampling route reads.
 *
 * The counterpart of `setQuality()` on the TypeScript side: that owns the full profile
 * (which also covers loft/revolve facets and mesh primitive segments, decided in JS), and
 * pushes the four dials the exact-curve kernel needs down here. Sanitised on the way in,
 * so a nonsense dial falls back to the default rather than emptying a polyline or hanging
 * a sampling loop.
 * @param {number} segments_per_turn
 * @param {number} chord_tolerance
 * @param {number} min_segments
 * @param {number} max_segments
 */
export function setTessellationQuality(segments_per_turn, chord_tolerance, min_segments, max_segments) {
    wasm.setTessellationQuality(segments_per_turn, chord_tolerance, min_segments, max_segments);
}

/**
 * Sweep a profile rigidly along a path (see `sketch::sweep::sweep_profile`). `rings` and
 * `path` are arrays of `[x, y, z]`, the exterior first; `up` is empty or `[x, y, z]`.
 * @param {any} rings
 * @param {boolean} closed_profile
 * @param {any} path
 * @param {Float64Array} up
 * @param {boolean} solid
 * @param {boolean} auto_rotate
 * @returns {MeshJs}
 */
export function sweepProfile(rings, closed_profile, path, up, solid, auto_rotate) {
    const ptr0 = passArrayF64ToWasm0(up, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.sweepProfile(rings, closed_profile, path, ptr0, len0, solid, auto_rotate);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return MeshJs.__wrap(ret[0]);
}

/**
 * [`sweep_profile`] along a curve, on the curve's own frames (see
 * `sketch::sweep::sweep_profile_on_curve`).
 * @param {any} rings
 * @param {boolean} closed_profile
 * @param {Curve3DJs} path
 * @param {Float64Array} up
 * @param {boolean} solid
 * @param {boolean} auto_rotate
 * @returns {MeshJs}
 */
export function sweepProfileOnCurve(rings, closed_profile, path, up, solid, auto_rotate) {
    _assertClass(path, Curve3DJs);
    const ptr0 = passArrayF64ToWasm0(up, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.sweepProfileOnCurve(rings, closed_profile, path.__wbg_ptr, ptr0, len0, solid, auto_rotate);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return MeshJs.__wrap(ret[0]);
}

const EXPECTED_RESPONSE_TYPES = new Set(['basic', 'cors', 'default']);

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = module.ok && EXPECTED_RESPONSE_TYPES.has(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else {
                    throw e;
                }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }
}

function __wbg_get_imports() {
    const imports = {};
    imports.wbg = {};
    imports.wbg.__wbg_Error_52673b7de5a0ca89 = function(arg0, arg1) {
        const ret = Error(getStringFromWasm0(arg0, arg1));
        return ret;
    };
    imports.wbg.__wbg_Number_2d1dcfcf4ec51736 = function(arg0) {
        const ret = Number(arg0);
        return ret;
    };
    imports.wbg.__wbg_String_8f0eb39a4a4c2f66 = function(arg0, arg1) {
        const ret = String(arg1);
        const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
        getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    };
    imports.wbg.__wbg___wbindgen_bigint_get_as_i64_6e32f5e6aff02e1d = function(arg0, arg1) {
        const v = arg1;
        const ret = typeof(v) === 'bigint' ? v : undefined;
        getDataViewMemory0().setBigInt64(arg0 + 8 * 1, isLikeNone(ret) ? BigInt(0) : ret, true);
        getDataViewMemory0().setInt32(arg0 + 4 * 0, !isLikeNone(ret), true);
    };
    imports.wbg.__wbg___wbindgen_boolean_get_dea25b33882b895b = function(arg0) {
        const v = arg0;
        const ret = typeof(v) === 'boolean' ? v : undefined;
        return isLikeNone(ret) ? 0xFFFFFF : ret ? 1 : 0;
    };
    imports.wbg.__wbg___wbindgen_debug_string_adfb662ae34724b6 = function(arg0, arg1) {
        const ret = debugString(arg1);
        const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
        getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    };
    imports.wbg.__wbg___wbindgen_in_0d3e1e8f0c669317 = function(arg0, arg1) {
        const ret = arg0 in arg1;
        return ret;
    };
    imports.wbg.__wbg___wbindgen_is_bigint_0e1a2e3f55cfae27 = function(arg0) {
        const ret = typeof(arg0) === 'bigint';
        return ret;
    };
    imports.wbg.__wbg___wbindgen_is_function_8d400b8b1af978cd = function(arg0) {
        const ret = typeof(arg0) === 'function';
        return ret;
    };
    imports.wbg.__wbg___wbindgen_is_null_dfda7d66506c95b5 = function(arg0) {
        const ret = arg0 === null;
        return ret;
    };
    imports.wbg.__wbg___wbindgen_is_object_ce774f3490692386 = function(arg0) {
        const val = arg0;
        const ret = typeof(val) === 'object' && val !== null;
        return ret;
    };
    imports.wbg.__wbg___wbindgen_is_undefined_f6b95eab589e0269 = function(arg0) {
        const ret = arg0 === undefined;
        return ret;
    };
    imports.wbg.__wbg___wbindgen_jsval_eq_b6101cc9cef1fe36 = function(arg0, arg1) {
        const ret = arg0 === arg1;
        return ret;
    };
    imports.wbg.__wbg___wbindgen_jsval_loose_eq_766057600fdd1b0d = function(arg0, arg1) {
        const ret = arg0 == arg1;
        return ret;
    };
    imports.wbg.__wbg___wbindgen_number_get_9619185a74197f95 = function(arg0, arg1) {
        const obj = arg1;
        const ret = typeof(obj) === 'number' ? obj : undefined;
        getDataViewMemory0().setFloat64(arg0 + 8 * 1, isLikeNone(ret) ? 0 : ret, true);
        getDataViewMemory0().setInt32(arg0 + 4 * 0, !isLikeNone(ret), true);
    };
    imports.wbg.__wbg___wbindgen_string_get_a2a31e16edf96e42 = function(arg0, arg1) {
        const obj = arg1;
        const ret = typeof(obj) === 'string' ? obj : undefined;
        var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len1 = WASM_VECTOR_LEN;
        getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
        getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    };
    imports.wbg.__wbg___wbindgen_throw_dd24417ed36fc46e = function(arg0, arg1) {
        throw new Error(getStringFromWasm0(arg0, arg1));
    };
    imports.wbg.__wbg_booleanregion3djs_new = function(arg0) {
        const ret = BooleanRegion3DJs.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_call_abb4ff46ce38be40 = function() { return handleError(function (arg0, arg1) {
        const ret = arg0.call(arg1);
        return ret;
    }, arguments) };
    imports.wbg.__wbg_curve3djs_new = function(arg0) {
        const ret = Curve3DJs.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_done_62ea16af4ce34b24 = function(arg0) {
        const ret = arg0.done;
        return ret;
    };
    imports.wbg.__wbg_entries_83c79938054e065f = function(arg0) {
        const ret = Object.entries(arg0);
        return ret;
    };
    imports.wbg.__wbg_error_7534b8e9a36f1ab4 = function(arg0, arg1) {
        let deferred0_0;
        let deferred0_1;
        try {
            deferred0_0 = arg0;
            deferred0_1 = arg1;
            console.error(getStringFromWasm0(arg0, arg1));
        } finally {
            wasm.__wbindgen_free(deferred0_0, deferred0_1, 1);
        }
    };
    imports.wbg.__wbg_getRandomValues_9b655bdd369112f2 = function() { return handleError(function (arg0, arg1) {
        globalThis.crypto.getRandomValues(getArrayU8FromWasm0(arg0, arg1));
    }, arguments) };
    imports.wbg.__wbg_getTime_ad1e9878a735af08 = function(arg0) {
        const ret = arg0.getTime();
        return ret;
    };
    imports.wbg.__wbg_getTimezoneOffset_45389e26d6f46823 = function(arg0) {
        const ret = arg0.getTimezoneOffset();
        return ret;
    };
    imports.wbg.__wbg_get_6b7bd52aca3f9671 = function(arg0, arg1) {
        const ret = arg0[arg1 >>> 0];
        return ret;
    };
    imports.wbg.__wbg_get_af9dab7e9603ea93 = function() { return handleError(function (arg0, arg1) {
        const ret = Reflect.get(arg0, arg1);
        return ret;
    }, arguments) };
    imports.wbg.__wbg_instanceof_ArrayBuffer_f3320d2419cd0355 = function(arg0) {
        let result;
        try {
            result = arg0 instanceof ArrayBuffer;
        } catch (_) {
            result = false;
        }
        const ret = result;
        return ret;
    };
    imports.wbg.__wbg_instanceof_Float64Array_9fefccd7bfa2fefe = function(arg0) {
        let result;
        try {
            result = arg0 instanceof Float64Array;
        } catch (_) {
            result = false;
        }
        const ret = result;
        return ret;
    };
    imports.wbg.__wbg_instanceof_Map_084be8da74364158 = function(arg0) {
        let result;
        try {
            result = arg0 instanceof Map;
        } catch (_) {
            result = false;
        }
        const ret = result;
        return ret;
    };
    imports.wbg.__wbg_instanceof_Uint32Array_0e3c035c6ed948e0 = function(arg0) {
        let result;
        try {
            result = arg0 instanceof Uint32Array;
        } catch (_) {
            result = false;
        }
        const ret = result;
        return ret;
    };
    imports.wbg.__wbg_instanceof_Uint8Array_da54ccc9d3e09434 = function(arg0) {
        let result;
        try {
            result = arg0 instanceof Uint8Array;
        } catch (_) {
            result = false;
        }
        const ret = result;
        return ret;
    };
    imports.wbg.__wbg_isArray_51fd9e6422c0a395 = function(arg0) {
        const ret = Array.isArray(arg0);
        return ret;
    };
    imports.wbg.__wbg_isSafeInteger_ae7d3f054d55fa16 = function(arg0) {
        const ret = Number.isSafeInteger(arg0);
        return ret;
    };
    imports.wbg.__wbg_iterator_27b7c8b35ab3e86b = function() {
        const ret = Symbol.iterator;
        return ret;
    };
    imports.wbg.__wbg_length_22ac23eaec9d8053 = function(arg0) {
        const ret = arg0.length;
        return ret;
    };
    imports.wbg.__wbg_length_406f6daaaa453057 = function(arg0) {
        const ret = arg0.length;
        return ret;
    };
    imports.wbg.__wbg_length_d45040a40c570362 = function(arg0) {
        const ret = arg0.length;
        return ret;
    };
    imports.wbg.__wbg_matrix4js_new = function(arg0) {
        const ret = Matrix4Js.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_meshjs_new = function(arg0) {
        const ret = MeshJs.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_meshjs_unwrap = function(arg0) {
        const ret = MeshJs.__unwrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_new_0_23cedd11d9b40c9d = function() {
        const ret = new Date();
        return ret;
    };
    imports.wbg.__wbg_new_1ba21ce319a06297 = function() {
        const ret = new Object();
        return ret;
    };
    imports.wbg.__wbg_new_25f239778d6112b9 = function() {
        const ret = new Array();
        return ret;
    };
    imports.wbg.__wbg_new_6421f6084cc5bc5a = function(arg0) {
        const ret = new Uint8Array(arg0);
        return ret;
    };
    imports.wbg.__wbg_new_8a6f238a6ece86ea = function() {
        const ret = new Error();
        return ret;
    };
    imports.wbg.__wbg_new_b2db8aa2650f793a = function(arg0) {
        const ret = new Date(arg0);
        return ret;
    };
    imports.wbg.__wbg_new_from_slice_41e2764a343e3cb1 = function(arg0, arg1) {
        const ret = new Float32Array(getArrayF32FromWasm0(arg0, arg1));
        return ret;
    };
    imports.wbg.__wbg_new_from_slice_9a48ef80d2a51f94 = function(arg0, arg1) {
        const ret = new Float64Array(getArrayF64FromWasm0(arg0, arg1));
        return ret;
    };
    imports.wbg.__wbg_new_from_slice_db0691b69e9d3891 = function(arg0, arg1) {
        const ret = new Uint32Array(getArrayU32FromWasm0(arg0, arg1));
        return ret;
    };
    imports.wbg.__wbg_new_from_slice_f9c22b9153b26992 = function(arg0, arg1) {
        const ret = new Uint8Array(getArrayU8FromWasm0(arg0, arg1));
        return ret;
    };
    imports.wbg.__wbg_new_with_year_month_day_hr_min_sec_b77701fa8c756a9f = function(arg0, arg1, arg2, arg3, arg4, arg5) {
        const ret = new Date(arg0 >>> 0, arg1, arg2, arg3, arg4, arg5);
        return ret;
    };
    imports.wbg.__wbg_next_138a17bbf04e926c = function(arg0) {
        const ret = arg0.next;
        return ret;
    };
    imports.wbg.__wbg_next_3cfe5c0fe2a4cc53 = function() { return handleError(function (arg0) {
        const ret = arg0.next();
        return ret;
    }, arguments) };
    imports.wbg.__wbg_point3js_new = function(arg0) {
        const ret = Point3Js.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_point3js_unwrap = function(arg0) {
        const ret = Point3Js.__unwrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_polygonjs_new = function(arg0) {
        const ret = PolygonJs.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_polygonjs_unwrap = function(arg0) {
        const ret = PolygonJs.__unwrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_prototypesetcall_d3c4edbb4ef96ca1 = function(arg0, arg1, arg2) {
        Float64Array.prototype.set.call(getArrayF64FromWasm0(arg0, arg1), arg2);
    };
    imports.wbg.__wbg_prototypesetcall_dfe9b766cdc1f1fd = function(arg0, arg1, arg2) {
        Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
    };
    imports.wbg.__wbg_push_7d9be8f38fc13975 = function(arg0, arg1) {
        const ret = arg0.push(arg1);
        return ret;
    };
    imports.wbg.__wbg_raycasthitjs_new = function(arg0) {
        const ret = RaycastHitJs.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_set_3f1d0b984ed272ed = function(arg0, arg1, arg2) {
        arg0[arg1] = arg2;
    };
    imports.wbg.__wbg_set_781438a03c0c3c81 = function() { return handleError(function (arg0, arg1, arg2) {
        const ret = Reflect.set(arg0, arg1, arg2);
        return ret;
    }, arguments) };
    imports.wbg.__wbg_set_7df433eea03a5c14 = function(arg0, arg1, arg2) {
        arg0[arg1 >>> 0] = arg2;
    };
    imports.wbg.__wbg_stack_0ed75d68575b0f3c = function(arg0, arg1) {
        const ret = arg1.stack;
        const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
        getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    };
    imports.wbg.__wbg_value_57b7b035e117f7ee = function(arg0) {
        const ret = arg0.value;
        return ret;
    };
    imports.wbg.__wbg_vector3js_new = function(arg0) {
        const ret = Vector3Js.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_vertexjs_new = function(arg0) {
        const ret = VertexJs.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_vertexjs_unwrap = function(arg0) {
        const ret = VertexJs.__unwrap(arg0);
        return ret;
    };
    imports.wbg.__wbindgen_cast_2241b6af4c4b2941 = function(arg0, arg1) {
        // Cast intrinsic for `Ref(String) -> Externref`.
        const ret = getStringFromWasm0(arg0, arg1);
        return ret;
    };
    imports.wbg.__wbindgen_cast_4625c577ab2ec9ee = function(arg0) {
        // Cast intrinsic for `U64 -> Externref`.
        const ret = BigInt.asUintN(64, arg0);
        return ret;
    };
    imports.wbg.__wbindgen_cast_9ae0607507abb057 = function(arg0) {
        // Cast intrinsic for `I64 -> Externref`.
        const ret = arg0;
        return ret;
    };
    imports.wbg.__wbindgen_cast_d6cd19b81560fd6e = function(arg0) {
        // Cast intrinsic for `F64 -> Externref`.
        const ret = arg0;
        return ret;
    };
    imports.wbg.__wbindgen_init_externref_table = function() {
        const table = wasm.__wbindgen_externrefs;
        const offset = table.grow(4);
        table.set(0, undefined);
        table.set(offset + 0, undefined);
        table.set(offset + 1, null);
        table.set(offset + 2, true);
        table.set(offset + 3, false);
    };

    return imports;
}

function __wbg_finalize_init(instance, module) {
    wasm = instance.exports;
    __wbg_init.__wbindgen_wasm_module = module;
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;


    wasm.__wbindgen_start();
    return wasm;
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (typeof module !== 'undefined') {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (typeof module_or_path !== 'undefined') {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    // PATCHED by buildscripts/build-wasm.ts: the wasm-pack fallback
    //   module_or_path = new URL('meshup_bg.wasm', import.meta.url)
    // is removed on purpose. meshup never ships meshup_bg.wasm as a sibling file
    // (the bytes are inlined as base64 and passed in by src/loader.ts), and the
    // URL reference made bundlers such as webpack 5 fail with "Module not found".
    if (typeof module_or_path === 'undefined') {
        throw new Error('meshup wasm init: no module or path given. Use init()/initAsync() from meshup instead of calling the raw wasm glue.');
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync };
export default __wbg_init;
