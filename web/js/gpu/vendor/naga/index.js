import init, * as wasm from "./wasm/naga.js";
import { nagaVersion } from "./version.js";
// src/index.ts
var NagaError = class extends Error {
	constructor(kind, formatted) {
		super(formatted.split("\n", 1)[0]?.replace(/^error: /, ""));
		this.name = "NagaError";
		this.kind = kind;
		this.formatted = formatted;
	}
};
function wrap(kind, fn) {
	return (...args) => {
		try {
			return fn(...args);
		} catch (error) {
			if (!(error instanceof Error) || error instanceof WebAssembly.RuntimeError || error.message === "null pointer passed to rust") throw error;
			throw new NagaError(kind, error.message);
		}
	};
}
const parseWgsl = wrap("parse", wasm.parseWgsl);
const parseGlsl = wrap("parse", wasm.parseGlsl);
const parseSpirvBytes = wrap("parse", wasm.parseSpirv);
const validate = wrap("validation", wasm.validate);
const writeWgsl = wrap("write", wasm.writeWgsl);
const writeGlsl = wrap("write", wasm.writeGlsl);
const writeHlsl = wrap("write", wasm.writeHlsl);
const writeMsl = wrap("write", wasm.writeMsl);
const writeSpirv = wrap("write", wasm.writeSpirv);
function parseSpirv(words) {
	return parseSpirvBytes(words instanceof Uint32Array ? new Uint8Array(words.buffer, words.byteOffset, words.byteLength) : words);
}
function parse(input) {
	switch (input.from) {
		case "wgsl": return parseWgsl(input.source);
		case "glsl": return parseGlsl(input.source, input.parseOptions);
		case "spirv": return parseSpirv(input.source);
	}
}
function write(module, info, output) {
	switch (output.to) {
		case "wgsl": return writeWgsl(module, info, output.writeOptions);
		case "glsl": return writeGlsl(module, info, output.writeOptions);
		case "hlsl": return writeHlsl(module, info, output.writeOptions);
		case "msl": return writeMsl(module, info, output.writeOptions);
		case "spirv": return writeSpirv(module, info, output.writeOptions);
	}
}
function translate(input) {
	const module = parse(input);
	try {
		const info = validate(module);
		try {
			return write(module, info, input);
		} finally {
			info.free();
		}
	} finally {
		module.free();
	}
}
export { NagaError, init, nagaVersion, parseGlsl, parseSpirv, parseWgsl, translate, validate, writeGlsl, writeHlsl, writeMsl, writeSpirv, writeWgsl };

//# sourceMappingURL=index.js.map