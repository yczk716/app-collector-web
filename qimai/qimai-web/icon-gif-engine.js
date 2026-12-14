/* Generation engine from giftool.html; reference SHA256: e33c23a3807e2e85d02df0125d5fdae3d373847d59a3dd699f261c916751cc67 */
(function gifEngineFactory(document,engineURL){

// (c) Dean McNamee <dean@gmail.com>, 2013.
//
// https://github.com/deanm/omggif
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to
// deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
// sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
// FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
// IN THE SOFTWARE.
//
// omggif is a JavaScript implementation of a GIF 89a encoder and decoder,
// including animation and compression.  It does not rely on any specific
// underlying system, so should run in the browser, Node, or Plask.

"use strict";

// (c) Dean McNamee <dean@gmail.com>, 2013.
//
// https://github.com/deanm/omggif
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to
// deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
// sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
// FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
// IN THE SOFTWARE.
//
// omggif is a JavaScript implementation of a GIF 89a encoder and decoder,
// including animation and compression.  It does not rely on any specific
// underlying system, so should run in the browser, Node, or Plask.

"use strict";

function GifWriter(buf, width, height, gopts) {
  var p = 0;

  var gopts = gopts === undefined ? { } : gopts;
  var loop_count = gopts.loop === undefined ? null : gopts.loop;
  var global_palette = gopts.palette === undefined ? null : gopts.palette;

  if (width <= 0 || height <= 0 || width > 65535 || height > 65535)
    throw new Error("Width/Height invalid.");

  function check_palette_and_num_colors(palette) {
    var num_colors = palette.length;
    if (num_colors < 2 || num_colors > 256 ||  num_colors & (num_colors-1)) {
      throw new Error(
          "Invalid code/color length, must be power of 2 and 2 .. 256.");
    }
    return num_colors;
  }

  // - Header.
  buf[p++] = 0x47; buf[p++] = 0x49; buf[p++] = 0x46;  // GIF
  buf[p++] = 0x38; buf[p++] = 0x39; buf[p++] = 0x61;  // 89a

  // Handling of Global Color Table (palette) and background index.
  var gp_num_colors_pow2 = 0;
  var background = 0;
  if (global_palette !== null) {
    var gp_num_colors = check_palette_and_num_colors(global_palette);
    while (gp_num_colors >>= 1) ++gp_num_colors_pow2;
    gp_num_colors = 1 << gp_num_colors_pow2;
    --gp_num_colors_pow2;
    if (gopts.background !== undefined) {
      background = gopts.background;
      if (background >= gp_num_colors)
        throw new Error("Background index out of range.");
      // The GIF spec states that a background index of 0 should be ignored, so
      // this is probably a mistake and you really want to set it to another
      // slot in the palette.  But actually in the end most browsers, etc end
      // up ignoring this almost completely (including for dispose background).
      if (background === 0)
        throw new Error("Background index explicitly passed as 0.");
    }
  }

  // - Logical Screen Descriptor.
  // NOTE(deanm): w/h apparently ignored by implementations, but set anyway.
  buf[p++] = width & 0xff; buf[p++] = width >> 8 & 0xff;
  buf[p++] = height & 0xff; buf[p++] = height >> 8 & 0xff;
  // NOTE: Indicates 0-bpp original color resolution (unused?).
  buf[p++] = (global_palette !== null ? 0x80 : 0) |  // Global Color Table Flag.
             gp_num_colors_pow2;  // NOTE: No sort flag (unused?).
  buf[p++] = background;  // Background Color Index.
  buf[p++] = 0;  // Pixel aspect ratio (unused?).

  // - Global Color Table
  if (global_palette !== null) {
    for (var i = 0, il = global_palette.length; i < il; ++i) {
      var rgb = global_palette[i];
      buf[p++] = rgb >> 16 & 0xff;
      buf[p++] = rgb >> 8 & 0xff;
      buf[p++] = rgb & 0xff;
    }
  }

  if (loop_count !== null) {  // Netscape block for looping.
    if (loop_count < 0 || loop_count > 65535)
      throw new Error("Loop count invalid.");
    // Extension code, label, and length.
    buf[p++] = 0x21; buf[p++] = 0xff; buf[p++] = 0x0b;
    // NETSCAPE2.0
    buf[p++] = 0x4e; buf[p++] = 0x45; buf[p++] = 0x54; buf[p++] = 0x53;
    buf[p++] = 0x43; buf[p++] = 0x41; buf[p++] = 0x50; buf[p++] = 0x45;
    buf[p++] = 0x32; buf[p++] = 0x2e; buf[p++] = 0x30;
    // Sub-block
    buf[p++] = 0x03; buf[p++] = 0x01;
    buf[p++] = loop_count & 0xff; buf[p++] = loop_count >> 8 & 0xff;
    buf[p++] = 0x00;  // Terminator.
  }


  var ended = false;

  this.addFrame = function(x, y, w, h, indexed_pixels, opts) {
    if (ended === true) { --p; ended = false; }  // Un-end.

    opts = opts === undefined ? { } : opts;

    // TODO(deanm): Bounds check x, y.  Do they need to be within the virtual
    // canvas width/height, I imagine?
    if (x < 0 || y < 0 || x > 65535 || y > 65535)
      throw new Error("x/y invalid.");

    if (w <= 0 || h <= 0 || w > 65535 || h > 65535)
      throw new Error("Width/Height invalid.");

    if (indexed_pixels.length < w * h)
      throw new Error("Not enough pixels for the frame size.");

    var using_local_palette = true;
    var palette = opts.palette;
    if (palette === undefined || palette === null) {
      using_local_palette = false;
      palette = global_palette;
    }

    if (palette === undefined || palette === null)
      throw new Error("Must supply either a local or global palette.");

    var num_colors = check_palette_and_num_colors(palette);

    // Compute the min_code_size (power of 2), destroying num_colors.
    var min_code_size = 0;
    while (num_colors >>= 1) ++min_code_size;
    num_colors = 1 << min_code_size;  // Now we can easily get it back.

    var delay = opts.delay === undefined ? 0 : opts.delay;

    // From the spec:
    //     0 -   No disposal specified. The decoder is
    //           not required to take any action.
    //     1 -   Do not dispose. The graphic is to be left
    //           in place.
    //     2 -   Restore to background color. The area used by the
    //           graphic must be restored to the background color.
    //     3 -   Restore to previous. The decoder is required to
    //           restore the area overwritten by the graphic with
    //           what was there prior to rendering the graphic.
    //  4-7 -    To be defined.
    // NOTE(deanm): Dispose background doesn't really work, apparently most
    // browsers ignore the background palette index and clear to transparency.
    var disposal = opts.disposal === undefined ? 0 : opts.disposal;
    if (disposal < 0 || disposal > 3)  // 4-7 is reserved.
      throw new Error("Disposal out of range.");

    var use_transparency = false;
    var transparent_index = 0;
    if (opts.transparent !== undefined && opts.transparent !== null) {
      use_transparency = true;
      transparent_index = opts.transparent;
      if (transparent_index < 0 || transparent_index >= num_colors)
        throw new Error("Transparent color index.");
    }

    if (disposal !== 0 || use_transparency || delay !== 0) {
      // - Graphics Control Extension
      buf[p++] = 0x21; buf[p++] = 0xf9;  // Extension / Label.
      buf[p++] = 4;  // Byte size.

      buf[p++] = disposal << 2 | (use_transparency === true ? 1 : 0);
      buf[p++] = delay & 0xff; buf[p++] = delay >> 8 & 0xff;
      buf[p++] = transparent_index;  // Transparent color index.
      buf[p++] = 0;  // Block Terminator.
    }

    // - Image Descriptor
    buf[p++] = 0x2c;  // Image Seperator.
    buf[p++] = x & 0xff; buf[p++] = x >> 8 & 0xff;  // Left.
    buf[p++] = y & 0xff; buf[p++] = y >> 8 & 0xff;  // Top.
    buf[p++] = w & 0xff; buf[p++] = w >> 8 & 0xff;
    buf[p++] = h & 0xff; buf[p++] = h >> 8 & 0xff;
    // NOTE: No sort flag (unused?).
    // TODO(deanm): Support interlace.
    buf[p++] = using_local_palette === true ? (0x80 | (min_code_size-1)) : 0;

    // - Local Color Table
    if (using_local_palette === true) {
      for (var i = 0, il = palette.length; i < il; ++i) {
        var rgb = palette[i];
        buf[p++] = rgb >> 16 & 0xff;
        buf[p++] = rgb >> 8 & 0xff;
        buf[p++] = rgb & 0xff;
      }
    }

    p = GifWriterOutputLZWCodeStream(
            buf, p, min_code_size < 2 ? 2 : min_code_size, indexed_pixels);

    return p;
  };

  this.end = function() {
    if (ended === false) {
      buf[p++] = 0x3b;  // Trailer.
      ended = true;
    }
    return p;
  };

  this.getOutputBuffer = function() { return buf; };
  this.setOutputBuffer = function(v) { buf = v; };
  this.getOutputBufferPosition = function() { return p; };
  this.setOutputBufferPosition = function(v) { p = v; };
}

// Main compression routine, palette indexes -> LZW code stream.
// |index_stream| must have at least one entry.
function GifWriterOutputLZWCodeStream(buf, p, min_code_size, index_stream) {
  buf[p++] = min_code_size;
  var cur_subblock = p++;  // Pointing at the length field.

  var clear_code = 1 << min_code_size;
  var code_mask = clear_code - 1;
  var eoi_code = clear_code + 1;
  var next_code = eoi_code + 1;

  var cur_code_size = min_code_size + 1;  // Number of bits per code.
  var cur_shift = 0;
  // We have at most 12-bit codes, so we should have to hold a max of 19
  // bits here (and then we would write out).
  var cur = 0;

  function emit_bytes_to_buffer(bit_block_size) {
    while (cur_shift >= bit_block_size) {
      buf[p++] = cur & 0xff;
      cur >>= 8; cur_shift -= 8;
      if (p === cur_subblock + 256) {  // Finished a subblock.
        buf[cur_subblock] = 255;
        cur_subblock = p++;
      }
    }
  }

  function emit_code(c) {
    cur |= c << cur_shift;
    cur_shift += cur_code_size;
    emit_bytes_to_buffer(8);
  }

  // I am not an expert on the topic, and I don't want to write a thesis.
  // However, it is good to outline here the basic algorithm and the few data
  // structures and optimizations here that make this implementation fast.
  // The basic idea behind LZW is to build a table of previously seen runs
  // addressed by a short id (herein called output code).  All data is
  // referenced by a code, which represents one or more values from the
  // original input stream.  All input bytes can be referenced as the same
  // value as an output code.  So if you didn't want any compression, you
  // could more or less just output the original bytes as codes (there are
  // some details to this, but it is the idea).  In order to achieve
  // compression, values greater then the input range (codes can be up to
  // 12-bit while input only 8-bit) represent a sequence of previously seen
  // inputs.  The decompressor is able to build the same mapping while
  // decoding, so there is always a shared common knowledge between the
  // encoding and decoder, which is also important for "timing" aspects like
  // how to handle variable bit width code encoding.
  //
  // One obvious but very important consequence of the table system is there
  // is always a unique id (at most 12-bits) to map the runs.  'A' might be
  // 4, then 'AA' might be 10, 'AAA' 11, 'AAAA' 12, etc.  This relationship
  // can be used for an effecient lookup strategy for the code mapping.  We
  // need to know if a run has been seen before, and be able to map that run
  // to the output code.  Since we start with known unique ids (input bytes),
  // and then from those build more unique ids (table entries), we can
  // continue this chain (almost like a linked list) to always have small
  // integer values that represent the current byte chains in the encoder.
  // This means instead of tracking the input bytes (AAAABCD) to know our
  // current state, we can track the table entry for AAAABC (it is guaranteed
  // to exist by the nature of the algorithm) and the next character D.
  // Therefor the tuple of (table_entry, byte) is guaranteed to also be
  // unique.  This allows us to create a simple lookup key for mapping input
  // sequences to codes (table indices) without having to store or search
  // any of the code sequences.  So if 'AAAA' has a table entry of 12, the
  // tuple of ('AAAA', K) for any input byte K will be unique, and can be our
  // key.  This leads to a integer value at most 20-bits, which can always
  // fit in an SMI value and be used as a fast sparse array / object key.

  // Output code for the current contents of the index buffer.
  var ib_code = index_stream[0] & code_mask;  // Load first input index.
  var code_table = { };  // Key'd on our 20-bit "tuple".

  emit_code(clear_code);  // Spec says first code should be a clear code.

  // First index already loaded, process the rest of the stream.
  for (var i = 1, il = index_stream.length; i < il; ++i) {
    var k = index_stream[i] & code_mask;
    var cur_key = ib_code << 8 | k;  // (prev, k) unique tuple.
    var cur_code = code_table[cur_key];  // buffer + k.

    // Check if we have to create a new code table entry.
    if (cur_code === undefined) {  // We don't have buffer + k.
      // Emit index buffer (without k).
      // This is an inline version of emit_code, because this is the core
      // writing routine of the compressor (and V8 cannot inline emit_code
      // because it is a closure here in a different context).  Additionally
      // we can call emit_byte_to_buffer less often, because we can have
      // 30-bits (from our 31-bit signed SMI), and we know our codes will only
      // be 12-bits, so can safely have 18-bits there without overflow.
      // emit_code(ib_code);
      cur |= ib_code << cur_shift;
      cur_shift += cur_code_size;
      while (cur_shift >= 8) {
        buf[p++] = cur & 0xff;
        cur >>= 8; cur_shift -= 8;
        if (p === cur_subblock + 256) {  // Finished a subblock.
          buf[cur_subblock] = 255;
          cur_subblock = p++;
        }
      }

      if (next_code === 4096) {  // Table full, need a clear.
        emit_code(clear_code);
        next_code = eoi_code + 1;
        cur_code_size = min_code_size + 1;
        code_table = { };
      } else {  // Table not full, insert a new entry.
        // Increase our variable bit code sizes if necessary.  This is a bit
        // tricky as it is based on "timing" between the encoding and
        // decoder.  From the encoders perspective this should happen after
        // we've already emitted the index buffer and are about to create the
        // first table entry that would overflow our current code bit size.
        if (next_code >= (1 << cur_code_size)) ++cur_code_size;
        code_table[cur_key] = next_code++;  // Insert into code table.
      }

      ib_code = k;  // Index buffer to single input k.
    } else {
      ib_code = cur_code;  // Index buffer to sequence in code table.
    }
  }

  emit_code(ib_code);  // There will still be something in the index buffer.
  emit_code(eoi_code);  // End Of Information.

  // Flush / finalize the sub-blocks stream to the buffer.
  emit_bytes_to_buffer(1);

  // Finish the sub-blocks, writing out any unfinished lengths and
  // terminating with a sub-block of length 0.  If we have already started
  // but not yet used a sub-block it can just become the terminator.
  if (cur_subblock + 1 === p) {  // Started but unused.
    buf[cur_subblock] = 0;
  } else {  // Started and used, write length and additional terminator block.
    buf[cur_subblock] = p - cur_subblock - 1;
    buf[p++] = 0;
  }
  return p;
}

function GifReader(buf) {
  var p = 0;

  // - Header (GIF87a or GIF89a).
  if (buf[p++] !== 0x47 ||            buf[p++] !== 0x49 || buf[p++] !== 0x46 ||
      buf[p++] !== 0x38 || (buf[p++]+1 & 0xfd) !== 0x38 || buf[p++] !== 0x61) {
    throw new Error("Invalid GIF 87a/89a header.");
  }

  // - Logical Screen Descriptor.
  var width = buf[p++] | buf[p++] << 8;
  var height = buf[p++] | buf[p++] << 8;
  var pf0 = buf[p++];  // <Packed Fields>.
  var global_palette_flag = pf0 >> 7;
  var num_global_colors_pow2 = pf0 & 0x7;
  var num_global_colors = 1 << (num_global_colors_pow2 + 1);
  var background = buf[p++];
  buf[p++];  // Pixel aspect ratio (unused?).

  var global_palette_offset = null;
  var global_palette_size   = null;

  if (global_palette_flag) {
    global_palette_offset = p;
    global_palette_size = num_global_colors;
    p += num_global_colors * 3;  // Seek past palette.
  }

  var no_eof = true;

  var frames = [ ];

  var delay = 0;
  var transparent_index = null;
  var disposal = 0;  // 0 - No disposal specified.
  var loop_count = null;

  this.width = width;
  this.height = height;

  while (no_eof && p < buf.length) {
    switch (buf[p++]) {
      case 0x21:  // Graphics Control Extension Block
        switch (buf[p++]) {
          case 0xff:  // Application specific block
            // Try if it's a Netscape block (with animation loop counter).
            if (buf[p   ] !== 0x0b ||  // 21 FF already read, check block size.
                // NETSCAPE2.0
                buf[p+1 ] == 0x4e && buf[p+2 ] == 0x45 && buf[p+3 ] == 0x54 &&
                buf[p+4 ] == 0x53 && buf[p+5 ] == 0x43 && buf[p+6 ] == 0x41 &&
                buf[p+7 ] == 0x50 && buf[p+8 ] == 0x45 && buf[p+9 ] == 0x32 &&
                buf[p+10] == 0x2e && buf[p+11] == 0x30 &&
                // Sub-block
                buf[p+12] == 0x03 && buf[p+13] == 0x01 && buf[p+16] == 0) {
              p += 14;
              loop_count = buf[p++] | buf[p++] << 8;
              p++;  // Skip terminator.
            } else {  // We don't know what it is, just try to get past it.
              p += 12;
              while (true) {  // Seek through subblocks.
                var block_size = buf[p++];
                // Bad block size (ex: undefined from an out of bounds read).
                if (!(block_size >= 0)) throw Error("Invalid block size");
                if (block_size === 0) break;  // 0 size is terminator
                p += block_size;
              }
            }
            break;

          case 0xf9:  // Graphics Control Extension
            if (buf[p++] !== 0x4 || buf[p+4] !== 0)
              throw new Error("Invalid graphics extension block.");
            var pf1 = buf[p++];
            delay = buf[p++] | buf[p++] << 8;
            transparent_index = buf[p++];
            if ((pf1 & 1) === 0) transparent_index = null;
            disposal = pf1 >> 2 & 0x7;
            p++;  // Skip terminator.
            break;

          // Plain Text Extension could be present and we just want to be able
          // to parse past it.  It follows the block structure of the comment
          // extension enough to reuse the path to skip through the blocks.
          case 0x01:  // Plain Text Extension (fallthrough to Comment Extension)
          case 0xfe:  // Comment Extension.
            while (true) {  // Seek through subblocks.
              var block_size = buf[p++];
              // Bad block size (ex: undefined from an out of bounds read).
              if (!(block_size >= 0)) throw Error("Invalid block size");
              if (block_size === 0) break;  // 0 size is terminator
              // console.log(buf.slice(p, p+block_size).toString('ascii'));
              p += block_size;
            }
            break;

          default:
            throw new Error(
                "Unknown graphic control label: 0x" + buf[p-1].toString(16));
        }
        break;

      case 0x2c:  // Image Descriptor.
        var x = buf[p++] | buf[p++] << 8;
        var y = buf[p++] | buf[p++] << 8;
        var w = buf[p++] | buf[p++] << 8;
        var h = buf[p++] | buf[p++] << 8;
        var pf2 = buf[p++];
        var local_palette_flag = pf2 >> 7;
        var interlace_flag = pf2 >> 6 & 1;
        var num_local_colors_pow2 = pf2 & 0x7;
        var num_local_colors = 1 << (num_local_colors_pow2 + 1);
        var palette_offset = global_palette_offset;
        var palette_size = global_palette_size;
        var has_local_palette = false;
        if (local_palette_flag) {
          var has_local_palette = true;
          palette_offset = p;  // Override with local palette.
          palette_size = num_local_colors;
          p += num_local_colors * 3;  // Seek past palette.
        }

        var data_offset = p;

        p++;  // codesize
        while (true) {
          var block_size = buf[p++];
          // Bad block size (ex: undefined from an out of bounds read).
          if (!(block_size >= 0)) throw Error("Invalid block size");
          if (block_size === 0) break;  // 0 size is terminator
          p += block_size;
        }

        frames.push({x: x, y: y, width: w, height: h,
                     has_local_palette: has_local_palette,
                     palette_offset: palette_offset,
                     palette_size: palette_size,
                     data_offset: data_offset,
                     data_length: p - data_offset,
                     transparent_index: transparent_index,
                     interlaced: !!interlace_flag,
                     delay: delay,
                     disposal: disposal});
        break;

      case 0x3b:  // Trailer Marker (end of file).
        no_eof = false;
        break;

      default:
        throw new Error("Unknown gif block: 0x" + buf[p-1].toString(16));
        break;
    }
  }

  this.numFrames = function() {
    return frames.length;
  };

  this.loopCount = function() {
    return loop_count;
  };

  this.frameInfo = function(frame_num) {
    if (frame_num < 0 || frame_num >= frames.length)
      throw new Error("Frame index out of range.");
    return frames[frame_num];
  };

  this.decodeAndBlitFrameBGRA = function(frame_num, pixels) {
    var frame = this.frameInfo(frame_num);
    var num_pixels = frame.width * frame.height;
    var index_stream = new Uint8Array(num_pixels);  // At most 8-bit indices.
    GifReaderLZWOutputIndexStream(
        buf, frame.data_offset, index_stream, num_pixels);
    var palette_offset = frame.palette_offset;

    // NOTE(deanm): It seems to be much faster to compare index to 256 than
    // to === null.  Not sure why, but CompareStub_EQ_STRICT shows up high in
    // the profile, not sure if it's related to using a Uint8Array.
    var trans = frame.transparent_index;
    if (trans === null) trans = 256;

    // We are possibly just blitting to a portion of the entire frame.
    // That is a subrect within the framerect, so the additional pixels
    // must be skipped over after we finished a scanline.
    var framewidth  = frame.width;
    var framestride = width - framewidth;
    var xleft       = framewidth;  // Number of subrect pixels left in scanline.

    // Output index of the top left corner of the subrect.
    var opbeg = ((frame.y * width) + frame.x) * 4;
    // Output index of what would be the left edge of the subrect, one row
    // below it, i.e. the index at which an interlace pass should wrap.
    var opend = ((frame.y + frame.height) * width + frame.x) * 4;
    var op    = opbeg;

    var scanstride = framestride * 4;

    // Use scanstride to skip past the rows when interlacing.  This is skipping
    // 7 rows for the first two passes, then 3 then 1.
    if (frame.interlaced === true) {
      scanstride += width * 4 * 7;  // Pass 1.
    }

    var interlaceskip = 8;  // Tracking the row interval in the current pass.

    for (var i = 0, il = index_stream.length; i < il; ++i) {
      var index = index_stream[i];

      if (xleft === 0) {  // Beginning of new scan line
        op += scanstride;
        xleft = framewidth;
        if (op >= opend) { // Catch the wrap to switch passes when interlacing.
          scanstride = framestride * 4 + width * 4 * (interlaceskip-1);
          // interlaceskip / 2 * 4 is interlaceskip << 1.
          op = opbeg + (framewidth + framestride) * (interlaceskip << 1);
          interlaceskip >>= 1;
        }
      }

      if (index === trans) {
        op += 4;
      } else {
        var r = buf[palette_offset + index * 3];
        var g = buf[palette_offset + index * 3 + 1];
        var b = buf[palette_offset + index * 3 + 2];
        pixels[op++] = b;
        pixels[op++] = g;
        pixels[op++] = r;
        pixels[op++] = 255;
      }
      --xleft;
    }
  };

  // I will go to copy and paste hell one day...
  this.decodeAndBlitFrameRGBA = function(frame_num, pixels) {
    var frame = this.frameInfo(frame_num);
    var num_pixels = frame.width * frame.height;
    var index_stream = new Uint8Array(num_pixels);  // At most 8-bit indices.
    GifReaderLZWOutputIndexStream(
        buf, frame.data_offset, index_stream, num_pixels);
    var palette_offset = frame.palette_offset;

    // NOTE(deanm): It seems to be much faster to compare index to 256 than
    // to === null.  Not sure why, but CompareStub_EQ_STRICT shows up high in
    // the profile, not sure if it's related to using a Uint8Array.
    var trans = frame.transparent_index;
    if (trans === null) trans = 256;

    // We are possibly just blitting to a portion of the entire frame.
    // That is a subrect within the framerect, so the additional pixels
    // must be skipped over after we finished a scanline.
    var framewidth  = frame.width;
    var framestride = width - framewidth;
    var xleft       = framewidth;  // Number of subrect pixels left in scanline.

    // Output index of the top left corner of the subrect.
    var opbeg = ((frame.y * width) + frame.x) * 4;
    // Output index of what would be the left edge of the subrect, one row
    // below it, i.e. the index at which an interlace pass should wrap.
    var opend = ((frame.y + frame.height) * width + frame.x) * 4;
    var op    = opbeg;

    var scanstride = framestride * 4;

    // Use scanstride to skip past the rows when interlacing.  This is skipping
    // 7 rows for the first two passes, then 3 then 1.
    if (frame.interlaced === true) {
      scanstride += width * 4 * 7;  // Pass 1.
    }

    var interlaceskip = 8;  // Tracking the row interval in the current pass.

    for (var i = 0, il = index_stream.length; i < il; ++i) {
      var index = index_stream[i];

      if (xleft === 0) {  // Beginning of new scan line
        op += scanstride;
        xleft = framewidth;
        if (op >= opend) { // Catch the wrap to switch passes when interlacing.
          scanstride = framestride * 4 + width * 4 * (interlaceskip-1);
          // interlaceskip / 2 * 4 is interlaceskip << 1.
          op = opbeg + (framewidth + framestride) * (interlaceskip << 1);
          interlaceskip >>= 1;
        }
      }

      if (index === trans) {
        op += 4;
      } else {
        var r = buf[palette_offset + index * 3];
        var g = buf[palette_offset + index * 3 + 1];
        var b = buf[palette_offset + index * 3 + 2];
        pixels[op++] = r;
        pixels[op++] = g;
        pixels[op++] = b;
        pixels[op++] = 255;
      }
      --xleft;
    }
  };
}

function GifReaderLZWOutputIndexStream(code_stream, p, output, output_length) {
  var min_code_size = code_stream[p++];

  var clear_code = 1 << min_code_size;
  var eoi_code = clear_code + 1;
  var next_code = eoi_code + 1;

  var cur_code_size = min_code_size + 1;  // Number of bits per code.
  // NOTE: This shares the same name as the encoder, but has a different
  // meaning here.  Here this masks each code coming from the code stream.
  var code_mask = (1 << cur_code_size) - 1;
  var cur_shift = 0;
  var cur = 0;

  var op = 0;  // Output pointer.

  var subblock_size = code_stream[p++];

  // TODO(deanm): Would using a TypedArray be any faster?  At least it would
  // solve the fast mode / backing store uncertainty.
  // var code_table = Array(4096);
  var code_table = new Int32Array(4096);  // Can be signed, we only use 20 bits.

  var prev_code = null;  // Track code-1.

  while (true) {
    // Read up to two bytes, making sure we always 12-bits for max sized code.
    while (cur_shift < 16) {
      if (subblock_size === 0) break;  // No more data to be read.

      cur |= code_stream[p++] << cur_shift;
      cur_shift += 8;

      if (subblock_size === 1) {  // Never let it get to 0 to hold logic above.
        subblock_size = code_stream[p++];  // Next subblock.
      } else {
        --subblock_size;
      }
    }

    // TODO(deanm): We should never really get here, we should have received
    // and EOI.
    if (cur_shift < cur_code_size)
      break;

    var code = cur & code_mask;
    cur >>= cur_code_size;
    cur_shift -= cur_code_size;

    // TODO(deanm): Maybe should check that the first code was a clear code,
    // at least this is what you're supposed to do.  But actually our encoder
    // now doesn't emit a clear code first anyway.
    if (code === clear_code) {
      // We don't actually have to clear the table.  This could be a good idea
      // for greater error checking, but we don't really do any anyway.  We
      // will just track it with next_code and overwrite old entries.

      next_code = eoi_code + 1;
      cur_code_size = min_code_size + 1;
      code_mask = (1 << cur_code_size) - 1;

      // Don't update prev_code ?
      prev_code = null;
      continue;
    } else if (code === eoi_code) {
      break;
    }

    // We have a similar situation as the decoder, where we want to store
    // variable length entries (code table entries), but we want to do in a
    // faster manner than an array of arrays.  The code below stores sort of a
    // linked list within the code table, and then "chases" through it to
    // construct the dictionary entries.  When a new entry is created, just the
    // last byte is stored, and the rest (prefix) of the entry is only
    // referenced by its table entry.  Then the code chases through the
    // prefixes until it reaches a single byte code.  We have to chase twice,
    // first to compute the length, and then to actually copy the data to the
    // output (backwards, since we know the length).  The alternative would be
    // storing something in an intermediate stack, but that doesn't make any
    // more sense.  I implemented an approach where it also stored the length
    // in the code table, although it's a bit tricky because you run out of
    // bits (12 + 12 + 8), but I didn't measure much improvements (the table
    // entries are generally not the long).  Even when I created benchmarks for
    // very long table entries the complexity did not seem worth it.
    // The code table stores the prefix entry in 12 bits and then the suffix
    // byte in 8 bits, so each entry is 20 bits.

    var chase_code = code < next_code ? code : prev_code;

    // Chase what we will output, either {CODE} or {CODE-1}.
    var chase_length = 0;
    var chase = chase_code;
    while (chase > clear_code) {
      chase = code_table[chase] >> 8;
      ++chase_length;
    }

    var k = chase;

    var op_end = op + chase_length + (chase_code !== code ? 1 : 0);
    if (op_end > output_length) {
      console.log("Warning, gif stream longer than expected.");
      return;
    }

    // Already have the first byte from the chase, might as well write it fast.
    output[op++] = k;

    op += chase_length;
    var b = op;  // Track pointer, writing backwards.

    if (chase_code !== code)  // The case of emitting {CODE-1} + k.
      output[op++] = k;

    chase = chase_code;
    while (chase_length--) {
      chase = code_table[chase];
      output[--b] = chase & 0xff;  // Write backwards.
      chase >>= 8;  // Pull down to the prefix code.
    }

    if (prev_code !== null && next_code < 4096) {
      code_table[next_code++] = prev_code << 8 | k;
      // TODO(deanm): Figure out this clearing vs code growth logic better.  I
      // have an feeling that it should just happen somewhere else, for now it
      // is awkward between when we grow past the max and then hit a clear code.
      // For now just check if we hit the max 12-bits (then a clear code should
      // follow, also of course encoded in 12-bits).
      if (next_code >= code_mask+1 && cur_code_size < 12) {
        ++cur_code_size;
        code_mask = code_mask << 1 | 1;
      }
    }

    prev_code = code;
  }

  if (op !== output_length) {
    console.log("Warning, gif stream shorter than expected.");
  }

  return output;
}

// CommonJS.
try { exports.GifWriter = GifWriter; exports.GifReader = GifReader } catch(e) {}



"use strict";
// 均匀采样一个完整周期，不重复起始相位或混入其他相位。
// [[CORE-TRANSFORM-BEGIN]]
function makeOutputFrames(frames, count, durationMs){
  return frames.map(function(frame){ return {rgba:frame.rgba,durationMs:durationMs}; });
}
function applyOverrides(frames, overrides){
  return frames.map(function(frame,i){ var o=overrides && overrides[i]; return o ? {rgba:o.rgba ? new Uint8ClampedArray(o.rgba) : frame.rgba,durationMs:o.durationMs || frame.durationMs} : frame; });
}
// 固定白底让透明区域可以通过后续碎片写回，既不残留旧像素，也不需要整帧清除。
function flattenFrame(rgba){
  var out = new Uint8ClampedArray(rgba.length);
  for (var i = 0; i < rgba.length; i += 4){
    var a = rgba[i + 3] / 255;
    for (var c = 0; c < 3; c++) out[i + c] = Math.round(rgba[i + c] * a + 255 * (1 - a));
    out[i + 3] = 255;
  }
  return out;
}
function makeFragmentFrames(frames, w, h, overrides){
  var result = [];
  var previous = new Uint8ClampedArray(w * h * 4), updated = new Int32Array(w * h);
  var columns = Math.ceil(w / 2), rows = Math.ceil(h / 2), anchors = [];
  var flatTargets=frames.map(function(frame,index){var edit=overrides&&overrides[index];return flattenFrame(edit&&edit.rgba?edit.rgba:frame.rgba);});
  for(var ay=0;ay+1<h&&anchors.length<4;ay+=2)for(var ax=0;ax+1<w&&anchors.length<4;ax+=2){
    var stable=true;
    for(var f=1;f<flatTargets.length&&stable;f++)for(var dy=0;dy<2&&stable;dy++)for(var dx=0;dx<2&&stable;dx++)for(var ch=0;ch<4;ch++){
      var k=((ay+dy)*w+ax+dx)*4+ch;if(flatTargets[f][k]!==flatTargets[0][k]){stable=false;break;}
    }
    if(stable)anchors.push((ay/2)*columns+ax/2);
  }
  // 所有变化像素必须更新；透明缺口仅保留在相同像素中，避免旧轮廓残留。
  frames.forEach(function(frame, index){
    var edit = overrides && overrides[index];
    var pixels = flatTargets[index];
    var rgba = new Uint8ClampedArray(pixels.length);
    if (index === 0){
      rgba.set(pixels); previous.set(pixels);
    } else {
      for (var y = 0; y < h; y += 2) for (var x = 0; x < w; x += 2){
        var candidates = [];
        for (var dy = 0; dy < 2 && y + dy < h; dy++) for (var dx = 0; dx < 2 && x + dx < w; dx++){
          var p = (y + dy) * w + x + dx, i = p * 4;
          var error = Math.abs(pixels[i] - previous[i]) + Math.abs(pixels[i + 1] - previous[i + 1]) + Math.abs(pixels[i + 2] - previous[i + 2]);
          candidates.push({p:p, local:dy * 2 + dx, error:error, score:error + (index - updated[p]) * 0.015});
        }
        var anchor = anchors.indexOf((y / 2) * columns + x / 2);
        if (anchor >= 0 && candidates.length === 4 && candidates.every(function(pixel){return pixel.error===0;})){
          // 四个微小区域编码帧序号，透明位置每帧轮换；纯色图也不重复。
          var phase = (index - 1) % 4;
          var hole = anchor === 0 ? phase : (Math.floor((index - 1) / Math.pow(4, anchor)) + phase) % 4;
          candidates = candidates.filter(function(pixel){ return pixel.local !== hole; });
        } else {
          candidates.sort(function(a, b){ return b.score - a.score || a.local - b.local; });
          var minimum=Math.ceil(candidates.length * 0.75);
          candidates = candidates.filter(function(pixel,rank){return rank<minimum || pixel.error>0;});
        }
        candidates.forEach(function(pixel){
          var i = pixel.p * 4;
          rgba.set(pixels.subarray(i, i + 4), i);
          previous.set(pixels.subarray(i, i + 4), i);
          updated[pixel.p] = index;
        });
      }
    }
    var frameDuration = Math.max(index === 0 ? 20 : 40, Math.round((edit && edit.durationMs || frame.durationMs) / 10) * 10);
    result.push({rgba:rgba, durationMs:frameDuration, sourceIndex:index});
  });
  return result;
}
function prepareOutputAnimation(sourceFrames,tpl,spec,overrides){
  var renderSpec=Object.assign({},spec,{w:180,h:180,frames:35,durationMs:40,frameDurations:Array(35).fill(40)});
  var targets=applyTemplateLive(sourceFrames,tpl,renderSpec);
  return {targets:targets,fragments:makeFragmentFrames(targets,180,180,overrides),protectedLines:targets.protectedLines||0,safeLines:targets.safeLines||0};
}
// [[CORE-TRANSFORM-END]]
// [[CORE-CODEC-BEGIN]]
// 同一动画共用调色板，避免逐帧调色造成颜色闪烁。
function buildAnimationPalette(frames,maxColors){
  var histogram=new Map();
  frames.forEach(function(frame){for(var i=0;i<frame.rgba.length;i+=4){if(frame.rgba[i+3]<128)continue; var r=frame.rgba[i],g=frame.rgba[i+1],b=frame.rgba[i+2]; var key=((r>>2)<<12)|((g>>2)<<6)|(b>>2); var c=histogram.get(key);if(c){c[0]+=r;c[1]+=g;c[2]+=b;c[3]++;}else histogram.set(key,[r,g,b,1]);}});
  var colors=Array.from(histogram.values()).map(function(c){return [c[0]/c[3],c[1]/c[3],c[2]/c[3],c[3]];});
  if(!colors.length)colors=[[0,0,0,1]];
  var boxes=[colors];
  while(boxes.length<Math.min(maxColors,255)){
    var best=-1,channel=0,score=-1;
    boxes.forEach(function(box,index){if(box.length<2)return;for(var k=0;k<3;k++){var min=255,max=0,weight=0;box.forEach(function(c){min=Math.min(min,c[k]);max=Math.max(max,c[k]);weight+=c[3];});var v=(max-min)*Math.sqrt(weight);if(v>score){score=v;best=index;channel=k;}}});
    if(best<0)break;
    var box=boxes[best];box.sort(function(a,b){return a[channel]-b[channel];});var weight=box.reduce(function(sum,c){return sum+c[3];},0),acc=0,split=1;
    for(var j=0;j<box.length-1;j++){acc+=box[j][3];split=j+1;if(acc>=weight/2)break;}
    boxes.splice(best,1,box.slice(0,split),box.slice(split));
  }
  return boxes.map(function(box){var sum=[0,0,0],n=0;box.forEach(function(c){n+=c[3];for(var k=0;k<3;k++)sum[k]+=c[k]*c[3];});return sum.map(function(v){return Math.round(v/n);});});
}
function encodeGIF(frames,w,h,opts){
  opts=opts||{};
  // GIF 的透明像素不会擦除上一帧。含透明区域时使用完整帧和 disposal=2。
  var hasTransparency=!opts.fragments && frames.some(function(frame){
    for(var i=3;i<frame.rgba.length;i+=4)if(frame.rgba[i]<128)return true;
    return false;
  });
  var colors=buildAnimationPalette(frames,opts.maxColors||255);
  var transparent=colors.length,packed=colors.map(function(c){return (c[0]<<16)|(c[1]<<8)|c[2];});packed.push(0);
  var size=2;while(size<packed.length)size*=2;while(packed.length<size)packed.push(0);
  var buf=new Uint8Array(1024+frames.length*(w*h*2+2048));
  var gopts={palette:packed,background:transparent};if(opts.loop===0)gopts.loop=0;
  var writer=new GifWriter(buf,w,h,gopts),previous=null,cache=new Map();
  for(var f=0;f<frames.length;f++){
    var rgba=frames[f].rgba,indices=new Uint8Array(w*h);
    for(var i=0;i<indices.length;i++){
      var k=i*4;if(rgba[k+3]<128){indices[i]=transparent;continue;}
      var key=(rgba[k]<<16)|(rgba[k+1]<<8)|rgba[k+2],idx=cache.get(key);
      if(idx===undefined){var best=Infinity;idx=0;for(var c=0;c<colors.length;c++){var dr=rgba[k]-colors[c][0],dg=rgba[k+1]-colors[c][1],db=rgba[k+2]-colors[c][2];var distance=dr*dr+dg*dg+db*db;if(distance<best){best=distance;idx=c;}}cache.set(key,idx);}
      indices[i]=idx;
    }
    var x=0,y=0,fw=w,fh=h,data=indices;
    if(!opts.fragments && opts.delta!==false && !hasTransparency && previous){
      var minX=w,minY=h,maxX=-1,maxY=-1;
      for(var i=0;i<indices.length;i++){if(indices[i]!==previous[i]){var xx=i%w,yy=Math.floor(i/w);minX=Math.min(minX,xx);maxX=Math.max(maxX,xx);minY=Math.min(minY,yy);maxY=Math.max(maxY,yy);}}
      if(maxX<0){fw=fh=1;data=new Uint8Array([transparent]);}
      else{x=minX;y=minY;fw=maxX-minX+1;fh=maxY-minY+1;data=new Uint8Array(fw*fh);for(var yy=0;yy<fh;yy++)for(var xx=0;xx<fw;xx++){var k=(y+yy)*w+x+xx;data[yy*fw+xx]=indices[k]===previous[k]?transparent:indices[k];}}
    }
    writer.addFrame(x,y,fw,fh,data,{delay:Math.max(opts.fragments && f > 0 ? 4 : 2,Math.min(65535,Math.round(frames[f].durationMs/10))),disposal:hasTransparency?2:1,transparent:transparent});
    previous=indices;
  }
  return buf.slice(0,writer.end());
}
// ---------- 2MB 体积自适应：超限自动逐级降色重编码 ----------
function encodeGifWithBudget(frames, w, h, opts){
  opts = opts || {};
  var limit = opts.limitBytes === undefined ? 2 * 1024 * 1024 : opts.limitBytes;
  var levels = opts.maxColorsLevels || [256, 192, 128, 96, 64, 48, 32, 24, 16];
  var lastBytes = null, usedLevel = levels[0];
  for (var i = 0; i < levels.length; i++){
    usedLevel = levels[i];
    lastBytes = encodeGIF(frames, w, h, { loop: opts.loop, dither: !!opts.dither, maxColors: usedLevel, delta: opts.delta, disposal: opts.disposal, fragments: opts.fragments });
    if (lastBytes.length <= limit){
      return { bytes: lastBytes, maxColors: usedLevel, fitted: i > 0, over: false };
    }
  }
  return { bytes: lastBytes, maxColors: usedLevel, fitted: true, over: true };
}
// ---------- 解码：返回全画布 RGBA 帧数组（处理 disposal，合成播放视角） ----------
// opts.warmup: 先静默重放的轮数（差分帧动画需 1 轮铺垫基础状态，warmup=1 模拟真实播放器跨循环稳态）
function decodeGIF(bytes, opts){
  opts = opts || {};
  var gr = new GifReader(bytes);
  var w = gr.width, h = gr.height;
  var canvas = new Uint8ClampedArray(w * h * 4);
  var frames = [];
  var total = gr.numFrames();
  var warm = opts.warmup | 0;
  for (var pass = 0; pass <= warm; pass++){
    for (var i = 0; i < total; i++){
      var fi = gr.frameInfo(i);
      var saved = fi.disposal === 3 ? canvas.slice() : null;
      gr.decodeAndBlitFrameRGBA(i, canvas);
      if (pass === warm) frames.push({ rgba: new Uint8ClampedArray(canvas), durationMs: fi.delay * 10 });
      if (fi.disposal === 2){
        for (var y = fi.y; y < fi.y + fi.height && y < h; y++){
          var off = (y * w + fi.x) * 4;
          canvas.fill(0, off, off + fi.width * 4);
        }
      } else if (fi.disposal === 3 && saved !== null){
        canvas.set(saved);
      }
    }
  }
  return { width: w, height: h, loopRaw: gr.loopCount(), frames: frames };
}
// ---------- 拆帧视角：每帧原始数据（叠加在空白画布上，不做帧间合成） ----------
function extractRawFrames(bytes){
  var gr = new GifReader(bytes);
  var w = gr.width, h = gr.height, out = [];
  for (var i = 0; i < gr.numFrames(); i++){
    var buf = new Uint8ClampedArray(w * h * 4);
    gr.decodeAndBlitFrameRGBA(i, buf);
    out.push({ rgba: buf, fi: gr.frameInfo(i) });
  }
  return { width: w, height: h, frames: out };
}
// ---------- 输出参数硬校验 ----------

function verifyOutput(bytes, w, h, expect){
  var gr = new GifReader(bytes);
  var checks = {
    size: bytes.length <= 2 * 1024 * 1024,
    width: gr.width === w,
    height: gr.height === h,
    frames: gr.numFrames() === expect.frames,
    loop: gr.loopCount() === (expect.loop === 1 ? null : expect.loop),
    delays: true,
    format: String.fromCharCode.apply(null, bytes.subarray(0, 6)) === 'GIF89a' && bytes[bytes.length - 1] === 0x3b,
    bounds: true,
    disposal: true,
    firstFull: true,
    fragments: true,
    uniqueFragments: true
  };
  var total = gr.numFrames();
  var masks = new Set();

  for (var i = 0; i < total; i++){
    var fi = gr.frameInfo(i);
    var expectedDelay = expect.durations ? expect.durations[i] : expect.delayMs;
    if (fi.delay * 10 !== Math.max(expect.fragments && i > 0 ? 40 : 20, Math.round(expectedDelay / 10) * 10)) checks.delays = false;
    if (fi.width < 1 || fi.height < 1 || fi.x + fi.width > w || fi.y + fi.height > h) checks.bounds = false;
    if (fi.disposal !== 1 && fi.disposal !== 2) checks.disposal = false;
    if (fi.disposal === 2 && (fi.x !== 0 || fi.y !== 0 || fi.width !== w || fi.height !== h)) checks.disposal = false;
    if (expect.fragments){
      if (fi.disposal !== 1) checks.disposal = false;
      var raw = new Uint8ClampedArray(w * h * 4);
      gr.decodeAndBlitFrameRGBA(i, raw);
      var mask = new Uint8Array(w * h), occupied = 0;
      for (var p = 0; p < mask.length; p++){
        mask[p] = raw[p * 4 + 3] >= 128 ? 1 : 0;
        occupied += mask[p];
      }
      if (i === 0) checks.firstFull = occupied === w * h;
      else {
        if (occupied === 0 || occupied >= w * h) checks.fragments = false;
        var key = mask.join('');
        if (masks.has(key)) checks.uniqueFragments = false;
        masks.add(key);
      }
    }
  }
  checks.all = checks.size && checks.width && checks.height && checks.frames && checks.loop && checks.delays && checks.format && checks.bounds && checks.disposal && checks.firstFull && checks.fragments && checks.uniqueFragments;
  return checks;
}
// ---------- CRC32 与 ZIP（拆帧器导出用，STORE 无压缩） ----------
// [[SPLIT-CORE-BEGIN]]
var CRC_TABLE = (function(){
  var t = new Uint32Array(256);
  for (var n = 0; n < 256; n++){
    var c = n;
    for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf){
  var c = 0xFFFFFFFF;
  for (var i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function buildZip(files){ // files: [{name: string, data: Uint8Array}]
  var enc = new TextEncoder();
  var chunks = [], central = [], offset = 0;
  function u16(v){ return [v & 255, (v >> 8) & 255]; }
  function u32(v){ return [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255]; }
  function push(arr){ chunks.push(Uint8Array.from(arr)); offset += arr.length; }
  function pushBytes(b){ chunks.push(b); offset += b.length; }
  for (var i = 0; i < files.length; i++){
    var nameB = enc.encode(files[i].name);
    var data = files[i].data;
    var crc = crc32(data);
    var lfhOff = offset;
    push(u32(0x04034B50)); push(u16(20)); push(u16(0)); push(u16(0)); push(u16(0)); push(u16(0x21)); // 1980-01-01
    push(u32(crc)); push(u32(data.length)); push(u32(data.length));
    push(u16(nameB.length)); push(u16(0));
    pushBytes(nameB); pushBytes(data);
    central.push({ nums: [].concat(u32(0x02014B50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0x21),
      u32(crc), u32(data.length), u32(data.length), u16(nameB.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(lfhOff)), name: nameB });
  }
  var cdStart = offset;
  for (var c = 0; c < central.length; c++){
    push(central[c].nums); pushBytes(central[c].name);
  }
  var cdSize = offset - cdStart;
  push(u32(0x06054B50)); push(u16(0)); push(u16(0));
  push(u16(files.length)); push(u16(files.length));
  push(u32(cdSize)); push(u32(cdStart)); push(u16(0));
  var total = 0, z = 0;
  for (z = 0; z < chunks.length; z++) total += chunks[z].length;
  var outBuf = new Uint8Array(total), pos = 0;
  for (z2 = 0; z2 < chunks.length; z2++){ outBuf.set(chunks[z2], pos); pos += chunks[z2].length; }
  return outBuf;
}
// ---------- 背景底色提取（淡入展示模板用） ----------
// 边缘环带采样 + 16 级/通道量化取众数桶均值；边缘以透明为主时退化为全图不透明主色；全透明 → 白
function extractBgColor(rgba, w, h){
  var buckets = {}, trans = 0, tot = 0;
  function sample(x, y){
    var i = (y * w + x) * 4;
    tot++;
    if (rgba[i + 3] < 128){ trans++; return; }
    var key = ((rgba[i] >> 4) << 8) | ((rgba[i + 1] >> 4) << 4) | (rgba[i + 2] >> 4);
    var b = buckets[key] || (buckets[key] = { n: 0, r: 0, g: 0, b: 0 });
    b.n++; b.r += rgba[i]; b.g += rgba[i + 1]; b.b += rgba[i + 2];
  }
  var m = Math.max(2, Math.round(Math.min(w, h) * 0.08));
  for (var x = 0; x < w; x += 2){
    for (var y = 0; y < m; y++){ sample(x, y); sample(x, h - 1 - y); }
  }
  for (var y2 = 0; y2 < h; y2 += 2){
    for (var x2 = 0; x2 < m; x2++){ sample(x2, y2); sample(w - 1 - x2, y2); }
  }
  if (trans > tot * 0.6){
    buckets = {}; tot = 0;
    for (var i2 = 0; i2 < w * h; i2 += 7){
      if (rgba[i2 * 4 + 3] < 128) continue;
      tot++;
      var k2 = ((rgba[i2 * 4] >> 4) << 8) | ((rgba[i2 * 4 + 1] >> 4) << 4) | (rgba[i2 * 4 + 2] >> 4);
      var b2 = buckets[k2] || (buckets[k2] = { n: 0, r: 0, g: 0, b: 0 });
      b2.n++; b2.r += rgba[i2 * 4]; b2.g += rgba[i2 * 4 + 1]; b2.b += rgba[i2 * 4 + 2];
    }
    if (!tot) return { r: 255, g: 255, b: 255 };
  }
  var best = null;
  for (var k3 in buckets) if (!best || buckets[k3].n > best.n) best = buckets[k3];
  if (!best) return { r: 255, g: 255, b: 255 };
  return { r: Math.round(best.r / best.n), g: Math.round(best.g / best.n), b: Math.round(best.b / best.n) };
}
// [[SPLIT-CORE-END]]
// [[CORE-CODEC-END]]


var SPEC = { w: 180, h: 180, frames: 18, durationMs: 40, loop: 0, limitBytes: 2 * 1024 * 1024 };
var TPL = { type: 'gentleScale', strength: 60, shine: false, textProtection:30, textRects:[] };
function rgbaToImageData(rgba, w, h){ return new ImageData(new Uint8ClampedArray(rgba), w, h); }
function fitContain(sw, sh, dw, dh){
  var s = Math.min(dw / sw, dh / sh);
  return { w: Math.max(1, Math.round(sw * s)), h: Math.max(1, Math.round(sh * s)) };
}
function imageToFrame(bitmap){
  var off = document.createElement('canvas');
  off.width = SPEC.w; off.height = SPEC.h;
  var ctx = off.getContext('2d');
  var fit = fitContain(bitmap.width, bitmap.height, SPEC.w, SPEC.h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, (SPEC.w - fit.w) / 2, (SPEC.h - fit.h) / 2, fit.w, fit.h);
  var rgba=ctx.getImageData(0, 0, SPEC.w, SPEC.h).data;
  // 保留原始细节用于动效，避免先缩成 180px 再放大而产生锯齿和色边。
  var resolution=Math.min(720,Math.max(SPEC.w,bitmap.width,bitmap.height));
  var original=document.createElement('canvas');original.width=original.height=resolution;
  var originalContext=original.getContext('2d',{willReadFrequently:true});
  var originalFit=fitContain(bitmap.width,bitmap.height,resolution,resolution);
  originalContext.imageSmoothingQuality='high';
  originalContext.drawImage(bitmap,(resolution-originalFit.w)/2,(resolution-originalFit.h)/2,originalFit.w,originalFit.h);
  rgba.highResolution={rgba:originalContext.getImageData(0,0,resolution,resolution).data,w:resolution,h:resolution};
  return rgba;
}
function scaleRgbaToCanvas(rgba, sw, sh){
  if (sw === SPEC.w && sh === SPEC.h) return new Uint8ClampedArray(rgba);
  var src = document.createElement('canvas');
  src.width = sw; src.height = sh;
  src.getContext('2d').putImageData(rgbaToImageData(rgba, sw, sh), 0, 0);
  var dst = document.createElement('canvas');
  dst.width = SPEC.w; dst.height = SPEC.h;
  var ctx = dst.getContext('2d');
  var fit = fitContain(sw, sh, SPEC.w, SPEC.h);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(src, (SPEC.w - fit.w) / 2, (SPEC.h - fit.h) / 2, fit.w, fit.h);
  return ctx.getImageData(0, 0, SPEC.w, SPEC.h).data;
}

var subjectLayerCache=new WeakMap();
// 整体安全放大：预留空间，整图统一缩放，不使用局部形变或裁切。
function buildTextMask(src,w,h,rects){
 var size=w*h,mask=new Float32Array(size),palette=[],seen=new Uint8Array(size),queue=new Int32Array(size);
 const distance=(a,b)=>(a[0]-b[0])**2+(a[1]-b[1])**2+(a[2]-b[2])**2;
 for(var r of rects){
  var left=Math.max(0,Math.floor(r.x*w)),top=Math.max(0,Math.floor(r.y*h)),right=Math.min(w,Math.ceil((r.x+r.w)*w)),bottom=Math.min(h,Math.ceil((r.y+r.h)*h));if(right<=left||bottom<=top)continue;
  var edges=[[],[],[]],histogram=new Map();
  for(var y=top;y<bottom;y++)for(var x=left;x<right;x++){
   var k=(y*w+x)*4;if(src[k+3]<16)continue;
   var key=((src[k]>>5)<<6)|((src[k+1]>>5)<<3)|(src[k+2]>>5),bucket=histogram.get(key);if(!bucket){bucket=[0,0,0,0];histogram.set(key,bucket);}for(var c=0;c<3;c++)bucket[c]+=src[k+c];bucket[3]++;
   if(x===left||x===right-1||y===top||y===bottom-1)for(var c=0;c<3;c++)edges[c].push(src[k+c]);
  }
  var bg=edges.map(values=>{values.sort((a,b)=>a-b);return values.length?values[Math.floor(values.length/2)]:0;}),best=null,score=0,colors=[];
  for(var bucket of histogram.values()){if(bucket[3]<Math.max(2,size/32400))continue;var color=bucket.slice(0,3).map(v=>v/bucket[3]),contrast=distance(color,bg);if(contrast<45*45)continue;var rank=bucket[3]*contrast;if(rank>score){score=rank;best=color;}}
  if(!best)continue;colors.push(best);
  for(var bucket of histogram.values()){var color=bucket.slice(0,3).map(v=>v/bucket[3]);if(bucket[3]>=Math.max(3,size/10800)&&Math.max(...color)<65&&distance(color,bg)>55*55&&distance(color,best)>80*80){colors.push(color);break;}}
  for(var color of colors)if(!palette.some(c=>distance(c,color)<20*20))palette.push(color);
  var candidate=new Uint8Array(size);seen.fill(0);
  for(var y=top;y<bottom;y++)for(var x=left;x<right;x++){var k=(y*w+x)*4;if(src[k+3]<16)continue;var rgb=[src[k],src[k+1],src[k+2]];if(colors.some(color=>distance(rgb,color)<65*65))candidate[y*w+x]=1;}
  for(var y=top;y<bottom;y++)for(var x=left;x<right;x++){var p=y*w+x;if(!candidate[p]||seen[p])continue;
   var head=0,tail=1,touches=false;queue[0]=p;seen[p]=1;
   while(head<tail){var q=queue[head++],xx=q%w,yy=Math.floor(q/w);
    if((xx===left&&left>0)||(xx===right-1&&right<w)||(yy===top&&top>0)||(yy===bottom-1&&bottom<h))touches=true;
    for(var dy=-1;dy<=1;dy++)for(var dx=-1;dx<=1;dx++){var nx=xx+dx,ny=yy+dy;if(nx<left||nx>=right||ny<top||ny>=bottom)continue;var n=ny*w+nx;if(candidate[n]&&!seen[n]){seen[n]=1;queue[tail++]=n;}}
   }
   if(touches||tail<Math.max(2,size/64800))continue;
   var radius=Math.max(1,Math.round(Math.min(w,h)/180));
   for(var n=0;n<tail;n++){var q=queue[n],xx=q%w,yy=Math.floor(q/w);for(var dy=-radius;dy<=radius;dy++)for(var dx=-radius;dx<=radius;dx++){var nx=xx+dx,ny=yy+dy;if(nx>=left&&nx<right&&ny>=top&&ny<bottom)mask[ny*w+nx]=1;}}
  }
 }
 mask.palette=palette;return mask;
}
function extractTextLayer(src,base,mask,w,h){
 var colors=mask.palette||[],layer=new Float32Array(src.length);
 for(var p=0;p<w*h;p++)if(mask[p]){
  var k=p*4,bestError=Infinity,bestAlpha=0,bestColor=null;
  for(var color of colors){var numerator=0,denominator=0;for(var c=0;c<3;c++){var delta=color[c]-base[k+c];numerator+=(src[k+c]-base[k+c])*delta;denominator+=delta*delta;}
   var alpha=Math.max(0,Math.min(1,numerator/Math.max(1,denominator))),error=0;
   for(var c=0;c<3;c++)error+=(base[k+c]*(1-alpha)+color[c]*alpha-src[k+c])**2;
   if(error<bestError){bestError=error;bestAlpha=alpha;bestColor=color;}
  }
  if(bestAlpha<.06||!bestColor)continue;
  layer[k+3]=bestAlpha*(src[k+3]/255);
  // Recover edge colors from the repaired background instead of copying a rectangular background patch.
  for(var c=0;c<3;c++)layer[k+c]=Math.max(0,Math.min(255,(src[k+c]-base[k+c]*(1-bestAlpha))/bestAlpha));
 }
 return layer;
}
function repairTextBackground(src,w,h,mask){
  var size=w*h,out=new Uint8ClampedArray(src),filled=new Uint8Array(size),queue=new Int32Array(size),head=0,tail=0,holes=[];
  // 以邻近的未遮挡像素初始化，再对缺口做连续扩散修补；框内其余背景保持原图。
  for(var p=0;p<size;p++){if(mask[p]===0){filled[p]=1;queue[tail++]=p;}else holes.push(p);}
  while(head<tail){var p=queue[head++],x=p%w,y=Math.floor(p/w);var neighbors=[];if(x)neighbors.push(p-1);if(x+1<w)neighbors.push(p+1);if(y)neighbors.push(p-w);if(y+1<h)neighbors.push(p+w);
    for(var n of neighbors)if(!filled[n]){filled[n]=1;queue[tail++]=n;for(var c=0;c<4;c++)out[n*4+c]=out[p*4+c];}
  }
  if(!holes.length)return out;
  var current=new Float32Array(out),next=new Float32Array(current),iterations=Math.min(160,Math.max(48,Math.round(Math.min(w,h)/4)));
  for(var iteration=0;iteration<iterations;iteration++){
    for(var p of holes){var x=p%w,y=Math.floor(p/w),count=(x>0)+(x+1<w)+(y>0)+(y+1<h);
      for(var c=0;c<4;c++){var sum=0;if(x)sum+=current[(p-1)*4+c];if(x+1<w)sum+=current[(p+1)*4+c];if(y)sum+=current[(p-w)*4+c];if(y+1<h)sum+=current[(p+w)*4+c];next[p*4+c]=sum/count;}
    }var swap=current;current=next;next=swap;
  }
  for(var p of holes)for(var c=0;c<4;c++)out[p*4+c]=Math.round(current[p*4+c]);return out;
}
function makeScaleForeground(src,w,h,rects){
  rects=rects||[];var key=JSON.stringify(rects),cached=subjectLayerCache.get(src);if(cached&&cached.key===key)return cached.layer;
  // Test actual extracted strokes, not padded OCR boxes, at the maximum zoom.
  var mask=new Float32Array(w*h),unsafe=0;mask.palette=[];
  for(var rect of rects){
    // The padded OCR box fits at peak zoom: glyph extraction cannot affect the decision.
    var inset=(1-1/1.15)/2;
    if(rect.x>=inset&&rect.y>=inset&&rect.x+rect.w<=1-inset&&rect.y+rect.h<=1-inset)continue;
    var candidate=buildTextMask(src,w,h,[rect]),left=w,top=h,right=-1,bottom=-1;
    for(var q=0;q<w*h;q++)if(candidate[q]){var x=q%w,y=Math.floor(q/w);left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
    if(right<0)continue;
    var scale=1.15,cx=w/2,cy=h/2;
    if(cx+(left-cx)*scale>=0&&cy+(top-cy)*scale>=0&&cx+(right+1-cx)*scale<=w&&cy+(bottom+1-cy)*scale<=h)continue;
    unsafe++;for(var q=0;q<w*h;q++)if(candidate[q])mask[q]=candidate[q];mask.palette.push(...candidate.palette);
  }
  var base=unsafe?repairTextBackground(src,w,h,mask):new Uint8ClampedArray(src);
  var canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
  canvas.foregroundPixels=base;canvas.fixedSource=src;canvas.textMask=mask;canvas.textLayer=unsafe?extractTextLayer(src,base,mask,w,h):new Float32Array(src.length);canvas.textPixelIndices=[];for(var q=0;q<w*h;q++)if(canvas.textLayer[q*4+3]>0)canvas.textPixelIndices.push(q);canvas.textRegions=unsafe;canvas.safeTextRegions=rects.length-unsafe;
  canvas.scaleOrigin={x:w/2,y:h/2};canvas.getContext('2d').putImageData(new ImageData(base,w,h),0,0);
  subjectLayerCache.set(src,{key:key,layer:canvas});return canvas;
}
function scaleOrigin(foreground,w,h){
  return foreground.scaleOrigin || (foreground.scaleOrigin={x:w/2,y:h/2});
}
function renderSharpScale(src,foreground,w,h,scale){
  scale=Math.max(1,Math.min(1.15,scale));if(scale===1)return new Uint8ClampedArray(src);
  var canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
  var ctx=canvas.getContext('2d');ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(foreground,(w-w*scale)/2,(h-h*scale)/2,w*scale,h*scale);
  var result=ctx.getImageData(0,0,w,h).data;
  // 仅将文字像素按原位置叠回；非文字背景随主体统一缩放。
  for(var p of foreground.textPixelIndices){var k=p*4,alpha=foreground.textLayer[k+3];var bgAlpha=result[k+3]/255,outAlpha=alpha+bgAlpha*(1-alpha);for(var c=0;c<3;c++)result[k+c]=outAlpha?Math.round((foreground.textLayer[k+c]*alpha+result[k+c]*bgAlpha*(1-alpha))/outAlpha):0;result[k+3]=Math.round(outAlpha*255);}
  return result;
}
function applyTemplateLive(frames,tpl,spec){
  var src=frames[0].rgba,detail=src.highResolution||{rgba:src,w:spec.w,h:spec.h};
  var rects=Array.isArray(tpl.textRects)?tpl.textRects:[];
  var foreground=makeScaleForeground(detail.rgba,detail.w,detail.h,rects),out=[];
  foreground.textProtection=Math.max(15,Math.min(50,Number(tpl.textProtection)||30));
  var durations=spec.frameDurations||Array(spec.frames).fill(spec.durationMs),total=durations.reduce(function(a,b){return a+b;},0),elapsed=0;
  for(var t=0;t<spec.frames;t++){
    var phase=elapsed/total;
    var scale=1+0.15*Math.pow(Math.sin(Math.PI*phase),4);
    var rgba=renderSharpScale(detail.rgba,foreground,detail.w,detail.h,scale);
    if(detail.w!==spec.w||detail.h!==spec.h){
      var full=document.createElement('canvas');full.width=detail.w;full.height=detail.h;full.getContext('2d').putImageData(new ImageData(rgba,detail.w,detail.h),0,0);
      var reduced=document.createElement('canvas');reduced.width=spec.w;reduced.height=spec.h;
      var ctx=reduced.getContext('2d');ctx.imageSmoothingQuality='high';ctx.drawImage(full,0,0,spec.w,spec.h);rgba=ctx.getImageData(0,0,spec.w,spec.h).data;
    }
    out.push({rgba:rgba,durationMs:durations[t]});elapsed+=durations[t];
  }
  out.protectedLines=foreground.textRegions;out.safeLines=foreground.safeTextRegions||0;
  return out;
}

// ---------- 拆帧输出（自动生成） ----------
function meanDiff(a, b){
  if (a.length !== b.length) return 999;
  var s = 0;
  for (var i = 0; i < a.length; i += 4){
    s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  }
  return s / (a.length / 4 * 3);
}

 async function inputFrames(file){
  if(/\.gif$/i.test(file.name)||file.type==='image/gif'){
   const decoded=decodeGIF(new Uint8Array(await file.arrayBuffer()));
   return decoded.frames.slice(0,120).map(f=>({rgba:scaleRgbaToCanvas(f.rgba,decoded.width,decoded.height),durationMs:40}));
  }
  const bitmap=await createImageBitmap(file);
  try{return [{rgba:imageToFrame(bitmap),durationMs:40}];}finally{bitmap.close();}
 }
 function compute(source,tpl,spec){
 const animation=prepareOutputAnimation(source,tpl,spec,{});const frames=animation.fragments;
 const result=encodeGifWithBudget(frames,spec.w,spec.h,{loop:spec.loop,fragments:true,dither:false,limitBytes:spec.limitBytes});
 const checks=verifyOutput(result.bytes,spec.w,spec.h,{frames:frames.length,durations:frames.map(f=>f.durationMs),loop:spec.loop,fragments:true});
 if(!checks.all||result.over)throw new Error('输出未通过检查，请调整效果后重试。');
 const decoded=decodeGIF(result.bytes);
 if(!decoded.frames.some(f=>meanDiff(f.rgba,decoded.frames[0].rgba)>=.15))throw new Error('画面没有明显动效，请更换有细节的素材后重新生成。');
 return {bytes:result.bytes,frameCount:frames.length,protectedLines:animation.protectedLines};
 }

Object.freeze(SPEC);Object.freeze(TPL);
var ocrReady=null;
function loadOcr(){
 if(globalThis.AppGifOcr)return Promise.resolve(globalThis.AppGifOcr);
 if(ocrReady)return ocrReady;
 ocrReady=new Promise(function(resolve,reject){var script=document.createElement('script');script.src=new URL('icon-gif-ocr.js?v=e33c23a3807e',engineURL).href;script.onload=function(){globalThis.AppGifOcr?resolve(globalThis.AppGifOcr):reject(new Error('文字识别组件初始化失败'));};script.onerror=function(){reject(new Error('文字识别组件加载失败，请重试'));};document.head.appendChild(script);}).catch(function(error){ocrReady=null;throw error;});return ocrReady;
}
async function prepare(file){var source=await inputFrames(file),ocr=await loadOcr(),result=await ocr.recognizeGlyphs(source[0].rgba);return {file:file,textRects:result.rects};}
async function generate(file,textRects){if(!Array.isArray(textRects))textRects=(await prepare(file)).textRects;subjectLayerCache=new WeakMap();return compute(await inputFrames(file),Object.assign({},TPL,{textRects:textRects}),SPEC);}
function createWorker(){
 const source='('+gifEngineFactory.toString()+')({createElement:function(){return new OffscreenCanvas(1,1);}},null);self.onmessage=async function(event){try{const result=await AppGifEngine.generate(event.data.file,event.data.textRects);self.postMessage({result:result},[result.bytes.buffer]);}catch(error){self.postMessage({error:error.message});}};';
 const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));try{return new Worker(url);}finally{URL.revokeObjectURL(url);}
}
globalThis.AppGifEngine=Object.freeze({spec:SPEC,template:TPL,prepare:prepare,generate:generate,createWorker:createWorker,referenceHash:'e33c23a3807e2e85d02df0125d5fdae3d373847d59a3dd699f261c916751cc67'});

})(globalThis.document,globalThis.document&&document.currentScript?document.currentScript.src:null);
