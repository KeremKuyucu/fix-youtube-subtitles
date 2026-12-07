(function (root) {
    'use strict';

    /**
     * Pure-JS MDX-Net (UVR-MDX-NET-Inst_Main) audio frontend and backend for experimental
     * WebGPU vocal removal inside the MV3 offscreen document.
     *
     * Model specifications (verified against UVR5 model_data.json & ONNX graph):
     *   - Model:        UVR-MDX-NET-Inst_Main.onnx (primary_stem: Instrumental, ~50.3 MB)
     *   - Input/Output: [1, 4, 2048, 256] float32 -> channels [L_re, L_im, R_re, R_im]
     *   - STFT:         n_fft = 5120 (5 * 1024), hop_length = 1024, dim_f = 2048, dim_t = 256
     *   - Sample rate:  44100 Hz, chunk_samples = 1024 * 255 = 261120 (~5.9211 s)
     *   - Compensation: 1.025
     */

    const MDX_MODEL_URL = 'https://huggingface.co/seanghay/uvr_models/resolve/main/UVR-MDX-NET-Inst_Main.onnx';
    const MDX_CACHE_NAME = 'fys-mdx-models-v1';
    const MDX_SR = 44100;
    const MDX_N_FFT = 5120;
    const MDX_HOP = 1024;
    const MDX_DIM_F = 2048;
    const MDX_DIM_T = 256;
    const MDX_PAD = MDX_N_FFT >> 1; // 2560
    const MDX_CHUNK_SAMPLES = MDX_HOP * (MDX_DIM_T - 1); // 261120 (~5.9211s)
    const MDX_COMPENSATE = 1.025;
    const MDX_SLOT_STEP_SEC = 5.45;
    const MDX_OVERLAP_SEC = (MDX_CHUNK_SAMPLES / MDX_SR) - MDX_SLOT_STEP_SEC; // ~0.4711s

    // Precomputed tables for fast mixed-radix 5 x 1024 FFT (N = 5120)
    const N2 = 1024;
    const RADIX5 = 5;
    const BIT_REV_1024 = new Uint16Array(N2);
    const COS_1024 = new Float32Array(N2 >> 1);
    const SIN_1024 = new Float32Array(N2 >> 1);
    const TW5_COS = new Float32Array(RADIX5 * N2);
    const TW5_SIN = new Float32Array(RADIX5 * N2);
    const W5_COS = new Float32Array(RADIX5 * RADIX5);
    const W5_SIN = new Float32Array(RADIX5 * RADIX5);
    const HANN_WIN = new Float32Array(MDX_N_FFT);
    const HANN_WIN2 = new Float32Array(MDX_N_FFT);

    (function initFftTables() {
        for (let i = 0; i < N2; i += 1) {
            let x = i;
            let r = 0;
            for (let b = 0; b < 10; b += 1) {
                r = (r << 1) | (x & 1);
                x >>= 1;
            }
            BIT_REV_1024[i] = r;
        }
        for (let k = 0; k < (N2 >> 1); k += 1) {
            const ang = (-2 * Math.PI * k) / N2;
            COS_1024[k] = Math.cos(ang);
            SIN_1024[k] = Math.sin(ang);
        }
        for (let m = 0; m < RADIX5; m += 1) {
            for (let k = 0; k < N2; k += 1) {
                const ang = (-2 * Math.PI * m * k) / MDX_N_FFT;
                TW5_COS[m * N2 + k] = Math.cos(ang);
                TW5_SIN[m * N2 + k] = Math.sin(ang);
            }
            for (let r = 0; r < RADIX5; r += 1) {
                const ang = (-2 * Math.PI * m * r) / RADIX5;
                W5_COS[r * RADIX5 + m] = Math.cos(ang);
                W5_SIN[r * RADIX5 + m] = Math.sin(ang);
            }
        }
        // Periodic Hann window matching torch.hann_window(5120, periodic=True)
        for (let n = 0; n < MDX_N_FFT; n += 1) {
            const w = 0.5 * (1 - Math.cos((2 * Math.PI * n) / MDX_N_FFT));
            HANN_WIN[n] = w;
            HANN_WIN2[n] = w * w;
        }
    })();

    /**
     * In-place radix-2 Cooley-Tukey FFT of length 1024.
     * When `inverse` is true, uses conjugate twiddles (caller scales by 1/N).
     */
    function fft1024(re, im, inverse) {
        const sign = inverse ? -1 : 1;
        for (let i = 0; i < N2; i += 1) {
            const j = BIT_REV_1024[i];
            if (j > i) {
                const tr = re[i]; re[i] = re[j]; re[j] = tr;
                const ti = im[i]; im[i] = im[j]; im[j] = ti;
            }
        }
        for (let size = 2; size <= N2; size <<= 1) {
            const half = size >> 1;
            const step = N2 / size;
            for (let start = 0; start < N2; start += size) {
                let twIdx = 0;
                for (let k = 0; k < half; k += 1) {
                    const wr = COS_1024[twIdx];
                    const wi = sign * SIN_1024[twIdx];
                    twIdx += step;
                    const idx1 = start + k;
                    const idx2 = idx1 + half;
                    const ur = re[idx1];
                    const ui = im[idx1];
                    const vr = re[idx2] * wr - im[idx2] * wi;
                    const vi = re[idx2] * wi + im[idx2] * wr;
                    re[idx1] = ur + vr;
                    im[idx1] = ui + vi;
                    re[idx2] = ur - vr;
                    im[idx2] = ui - vi;
                }
            }
        }
    }

    // Reusable scratch buffers for zero-allocation mixed-radix 5120-pt FFT/iFFT
    const subRe = [new Float32Array(N2), new Float32Array(N2), new Float32Array(N2), new Float32Array(N2), new Float32Array(N2)];
    const subIm = [new Float32Array(N2), new Float32Array(N2), new Float32Array(N2), new Float32Array(N2), new Float32Array(N2)];
    const fullSpecRe = new Float32Array(MDX_N_FFT);
    const fullSpecIm = new Float32Array(MDX_N_FFT);
    const outFrameRe = new Float32Array(MDX_N_FFT);
    const outFrameIm = new Float32Array(MDX_N_FFT);
    const TOTAL_PADDED_LEN = MDX_CHUNK_SAMPLES + 2 * MDX_PAD;
    const stftFrameScratch = new Float32Array(MDX_N_FFT);
    const padScratch = new Float32Array(TOTAL_PADDED_LEN);
    const istftAccScratch = new Float32Array(TOTAL_PADDED_LEN);
    let cachedInvWsum = null;

    function getInvWsumTable() {
        if (cachedInvWsum) return cachedInvWsum;
        const wsum = new Float32Array(TOTAL_PADDED_LEN);
        for (let t = 0; t < MDX_DIM_T; t += 1) {
            const start = t * MDX_HOP;
            for (let i = 0; i < MDX_N_FFT; i += 1) {
                wsum[start + i] += HANN_WIN2[i];
            }
        }
        const inv = new Float32Array(MDX_CHUNK_SAMPLES);
        for (let i = 0; i < MDX_CHUNK_SAMPLES; i += 1) {
            const d = wsum[MDX_PAD + i];
            inv[i] = d > 1e-8 ? (1 / d) : 0;
        }
        cachedInvWsum = inv;
        return inv;
    }

    /**
     * Mixed-radix 5 x 1024 complex FFT/iFFT of length 5120.
     * X[k + r*1024] = sum_{m=0..4} W_5^{r*m} * (W_5120^{m*k} * FFT_1024(x[5*n + m])[k]).
     * Pass `maxBands = 2` for forward STFT (only bins 0..2047 needed) and `outIm = null`
     * for Hermitian real-valued iSTFT to skip redundant imaginary sums.
     */
    function fft5120(inRe, inIm, outRe, outIm, inverse, maxBands = RADIX5) {
        const sign = inverse ? -1 : 1;
        for (let m = 0; m < RADIX5; m += 1) {
            const sr = subRe[m];
            const si = subIm[m];
            for (let n = 0; n < N2; n += 1) {
                const idx = n * RADIX5 + m;
                sr[n] = inRe[idx];
                si[n] = inIm ? inIm[idx] : 0;
            }
            fft1024(sr, si, inverse);
            if (m > 0) {
                const base = m * N2;
                for (let k = 0; k < N2; k += 1) {
                    const wr = TW5_COS[base + k];
                    const wi = sign * TW5_SIN[base + k];
                    const a = sr[k];
                    const b = si[k];
                    sr[k] = a * wr - b * wi;
                    si[k] = a * wi + b * wr;
                }
            }
        }

        const scale = inverse ? (1 / MDX_N_FFT) : 1;
        const r0 = subRe[0], i0 = subIm[0];
        const r1 = subRe[1], i1 = subIm[1];
        const r2 = subRe[2], i2 = subIm[2];
        const r3 = subRe[3], i3 = subIm[3];
        const r4 = subRe[4], i4 = subIm[4];

        for (let r = 0; r < maxBands; r += 1) {
            const wBase = r * RADIX5;
            const c1 = W5_COS[wBase + 1], s1 = sign * W5_SIN[wBase + 1];
            const c2 = W5_COS[wBase + 2], s2 = sign * W5_SIN[wBase + 2];
            const c3 = W5_COS[wBase + 3], s3 = sign * W5_SIN[wBase + 3];
            const c4 = W5_COS[wBase + 4], s4 = sign * W5_SIN[wBase + 4];
            const dstBase = r * N2;
            if (outIm) {
                for (let k = 0; k < N2; k += 1) {
                    const reSum = r0[k]
                        + (r1[k] * c1 - i1[k] * s1)
                        + (r2[k] * c2 - i2[k] * s2)
                        + (r3[k] * c3 - i3[k] * s3)
                        + (r4[k] * c4 - i4[k] * s4);
                    const imSum = i0[k]
                        + (r1[k] * s1 + i1[k] * c1)
                        + (r2[k] * s2 + i2[k] * c2)
                        + (r3[k] * s3 + i3[k] * c3)
                        + (r4[k] * s4 + i4[k] * c4);
                    outRe[dstBase + k] = reSum * scale;
                    outIm[dstBase + k] = imSum * scale;
                }
            } else {
                for (let k = 0; k < N2; k += 1) {
                    const reSum = r0[k]
                        + (r1[k] * c1 - i1[k] * s1)
                        + (r2[k] * c2 - i2[k] * s2)
                        + (r3[k] * c3 - i3[k] * s3)
                        + (r4[k] * c4 - i4[k] * s4);
                    outRe[dstBase + k] = reSum * scale;
                }
            }
        }
    }

    /**
     * Reflect-pads a 1D waveform by `MDX_PAD` on both sides, matching torch.stft(center=True).
     */
    function reflectPadChunk(src, dst = null) {
        const n = MDX_CHUNK_SAMPLES;
        const padded = dst || new Float32Array(TOTAL_PADDED_LEN);
        const copyLen = Math.min(n, src.length);
        padded.set(copyLen === src.length ? src : src.subarray(0, copyLen), MDX_PAD);
        if (copyLen < n) {
            padded.fill(0, MDX_PAD + copyLen, MDX_PAD + n);
        }
        for (let i = 0; i < MDX_PAD; i += 1) {
            const leftIdx = MDX_PAD - i;
            padded[i] = padded[MDX_PAD + leftIdx];
            const rightIdx = n - 2 - i;
            padded[MDX_PAD + n + i] = rightIdx >= 0 ? padded[MDX_PAD + rightIdx] : 0;
        }
        return padded;
    }

    /**
     * Computes the exact [1, 4, 2048, 256] float32 MDX-Net input tensor from stereo 44.1 kHz
     * waveforms (each of length <= 261120). Channels are laid out as [L_re, L_im, R_re, R_im].
     */
    function stftStereoToMdxTensor(left44k, right44k) {
        const planeStride = MDX_DIM_F * MDX_DIM_T;
        const tensorData = new Float32Array(4 * planeStride);
        const frameBuf = stftFrameScratch;

        const channels = [left44k, right44k];
        for (let ch = 0; ch < 2; ch += 1) {
            const padded = reflectPadChunk(channels[ch], padScratch);
            const rePlaneOffset = (ch * 2) * planeStride;
            const imPlaneOffset = (ch * 2 + 1) * planeStride;

            for (let t = 0; t < MDX_DIM_T; t += 1) {
                const start = t * MDX_HOP;
                for (let i = 0; i < MDX_N_FFT; i += 1) {
                    frameBuf[i] = padded[start + i] * HANN_WIN[i];
                }
                fft5120(frameBuf, null, outFrameRe, outFrameIm, false, 2);
                for (let f = 0; f < MDX_DIM_F; f += 1) {
                    const idx = f * MDX_DIM_T + t;
                    tensorData[rePlaneOffset + idx] = outFrameRe[f];
                    tensorData[imPlaneOffset + idx] = outFrameIm[f];
                }
            }
        }
        return tensorData;
    }

    /**
     * Reconstructs stereo 44.1 kHz instrumental waveforms from a [1, 4, 2048, 256] MDX-Net
     * output tensor via exact conjugate-symmetric 5120-pt iFFT and Hann overlap-add.
     */
    function istftMdxTensorToStereo(outData, outLen = MDX_CHUNK_SAMPLES, compensate = MDX_COMPENSATE) {
        const planeStride = MDX_DIM_F * MDX_DIM_T;
        const invWsum = getInvWsumTable();
        const safeOutLen = Math.max(1, Math.min(MDX_CHUNK_SAMPLES, outLen | 0));
        const results = [new Float32Array(safeOutLen), new Float32Array(safeOutLen)];
        const acc = istftAccScratch;

        for (let ch = 0; ch < 2; ch += 1) {
            acc.fill(0);
            const rePlaneOffset = (ch * 2) * planeStride;
            const imPlaneOffset = (ch * 2 + 1) * planeStride;

            for (let t = 0; t < MDX_DIM_T; t += 1) {
                fullSpecRe.fill(0);
                fullSpecIm.fill(0);
                // Populate positive frequencies [0..dim_f-1] and Hermitian conjugate mirror [N-f]
                const dcRe = outData[rePlaneOffset + t];
                const dcIm = outData[imPlaneOffset + t];
                fullSpecRe[0] = dcRe;
                fullSpecIm[0] = dcIm;
                for (let f = 1; f < MDX_DIM_F; f += 1) {
                    const idx = f * MDX_DIM_T + t;
                    const re = outData[rePlaneOffset + idx];
                    const im = outData[imPlaneOffset + idx];
                    fullSpecRe[f] = re;
                    fullSpecIm[f] = im;
                    fullSpecRe[MDX_N_FFT - f] = re;
                    fullSpecIm[MDX_N_FFT - f] = -im;
                }
                fft5120(fullSpecRe, fullSpecIm, outFrameRe, null, true, RADIX5);
                const start = t * MDX_HOP;
                for (let i = 0; i < MDX_N_FFT; i += 1) {
                    acc[start + i] += outFrameRe[i] * HANN_WIN[i];
                }
            }

            const dst = results[ch];
            for (let i = 0; i < safeOutLen; i += 1) {
                const invD = invWsum[i];
                const val = invD > 0 ? acc[MDX_PAD + i] * invD * compensate : 0;
                dst[i] = val > 1 ? 1 : (val < -1 ? -1 : val);
            }
        }

        return { left: results[0], right: results[1] };
    }

    /**
     * Linearly resamples stereo Float32Audio channels from `srcRate` to `dstRate`.
     */
    function resampleStereo(left, right, srcRate, dstRate) {
        if (!left || left.length === 0) return { left: new Float32Array(0), right: new Float32Array(0) };
        const safeRight = right && right.length === left.length ? right : left;
        if (srcRate === dstRate || !Number.isFinite(srcRate) || !Number.isFinite(dstRate) || srcRate <= 0 || dstRate <= 0) {
            return { left: new Float32Array(left), right: new Float32Array(safeRight) };
        }
        const ratio = srcRate / dstRate;
        const outLen = Math.max(1, Math.round(left.length / ratio));
        const outL = new Float32Array(outLen);
        const outR = new Float32Array(outLen);
        const maxIdx = left.length - 1;
        for (let i = 0; i < outLen; i += 1) {
            const pos = i * ratio;
            const i0 = Math.min(maxIdx, Math.floor(pos));
            const i1 = Math.min(maxIdx, i0 + 1);
            const frac = pos - i0;
            outL[i] = left[i0] + (left[i1] - left[i0]) * frac;
            outR[i] = safeRight[i0] + (safeRight[i1] - safeRight[i0]) * frac;
        }
        return { left: outL, right: outR };
    }

    /**
     * Encodes stereo Float32 channels as interleaved Int16 base64 for compact IPC transfer.
     */
    function encodeStereoFloat32ToInt16Base64(left, right) {
        const len = Math.min(left.length, right.length);
        const i16 = new Int16Array(len * 2);
        for (let i = 0; i < len; i += 1) {
            const l = Math.max(-1, Math.min(1, left[i]));
            const r = Math.max(-1, Math.min(1, right[i]));
            i16[i * 2] = l < 0 ? Math.round(l * 32768) : Math.round(l * 32767);
            i16[i * 2 + 1] = r < 0 ? Math.round(r * 32768) : Math.round(r * 32767);
        }
        const u8 = new Uint8Array(i16.buffer);
        const CHUNK = 0x8000;
        let bin = '';
        for (let i = 0; i < u8.length; i += CHUNK) {
            bin += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + CHUNK)));
        }
        return btoa(bin);
    }

    /**
     * Decodes interleaved stereo Int16 base64 back into separate Float32 left/right channels.
     */
    function decodeStereoInt16Base64ToFloat32(b64) {
        if (typeof b64 !== 'string' || !b64) {
            return { left: new Float32Array(0), right: new Float32Array(0) };
        }
        const bin = atob(b64);
        const byteLen = bin.length & ~3; // 4 bytes per stereo Int16 sample frame
        if (byteLen < 4) return { left: new Float32Array(0), right: new Float32Array(0) };
        const u8 = new Uint8Array(byteLen);
        for (let i = 0; i < byteLen; i += 1) u8[i] = bin.charCodeAt(i);
        const i16 = new Int16Array(u8.buffer);
        const frames = i16.length >> 1;
        const left = new Float32Array(frames);
        const right = new Float32Array(frames);
        for (let i = 0; i < frames; i += 1) {
            left[i] = i16[i * 2] / 32768.0;
            right[i] = i16[i * 2 + 1] / 32768.0;
        }
        return { left, right };
    }

    const api = {
        MDX_MODEL_URL,
        MDX_CACHE_NAME,
        MDX_SR,
        MDX_N_FFT,
        MDX_HOP,
        MDX_DIM_F,
        MDX_DIM_T,
        MDX_CHUNK_SAMPLES,
        MDX_COMPENSATE,
        MDX_SLOT_STEP_SEC,
        MDX_OVERLAP_SEC,
        stftStereoToMdxTensor,
        istftMdxTensorToStereo,
        resampleStereo,
        encodeStereoFloat32ToInt16Base64,
        decodeStereoInt16Base64ToFloat32
    };

    root.FixYtSubMdxVocalRemover = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
