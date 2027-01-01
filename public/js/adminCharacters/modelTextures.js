  // ===== GLB 纹理修复辅助函数 =====
function createWhiteTextureDataURL() {
  // 1x1 白色 PNG 的 base64 编码
  return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
}

function needsTextureFix(uri) {
  if (!uri) return false;
  // 只有 data: 开头的内嵌纹理才不需要修复，其他都需要替换为占位符
  return !uri.startsWith('data:');
}

async function fixGLBTextureURIs(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const decoder = new TextDecoder();
  
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const length = view.getUint32(8, true);
  
  if (magic !== 0x46546c67) return arrayBuffer;
  
  let offset = 12;
  let jsonChunkData = null;
  let binaryChunkData = null;
  
  while (offset < length) {
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    
    if (chunkType === 0x4E4F534A) {
      const jsonBytes = new Uint8Array(arrayBuffer, offset + 8, chunkLength);
      jsonChunkData = JSON.parse(decoder.decode(jsonBytes));
    } else if (chunkType === 0x004E4942) {
      binaryChunkData = new Uint8Array(arrayBuffer, offset + 8, chunkLength);
    }
    
    offset += 8 + chunkLength;
  }
  
  if (!jsonChunkData || !jsonChunkData.images) return arrayBuffer;
  
  let needsFix = false;
  const externalURIs = [];
  
  jsonChunkData.images.forEach((img, i) => {
    if (img.uri && needsTextureFix(img.uri)) {
      needsFix = true;
      externalURIs.push({ index: i, uri: img.uri });
      console.warn(`[fixGLB] 发现外部纹理 ${i}: ${img.uri}`);
    }
  });
  
  if (!needsFix) return arrayBuffer;
  
  const whiteTextureDataURL = createWhiteTextureDataURL();
  externalURIs.forEach(({ index }) => {
    if (jsonChunkData.images[index]) {
      jsonChunkData.images[index].uri = whiteTextureDataURL;
      console.log(`[fixGLB] 已将纹理 ${index} 替换为白色占位符`);
    }
  });
  
  const jsonString = JSON.stringify(jsonChunkData);
  const jsonBytes = new TextEncoder().encode(jsonString);
  const padding = (4 - (jsonBytes.length % 4)) % 4;
  const paddedJsonLength = jsonBytes.length + padding;
  
  let binaryLength = binaryChunkData ? binaryChunkData.length : 0;
  const newBinaryPaddedLength = binaryLength > 0 ? binaryLength + ((4 - (binaryLength % 4)) % 4) : 0;
  const newLength = 12 + 8 + paddedJsonLength + (newBinaryPaddedLength > 0 ? 8 + newBinaryPaddedLength : 0);
  
  const newBuffer = new ArrayBuffer(newLength);
  const newView = new DataView(newBuffer);
  const newBytes = new Uint8Array(newBuffer);
  
  newView.setUint32(0, 0x46546c67, true);
  newView.setUint32(4, version, true);
  newView.setUint32(8, newLength, true);
  newView.setUint32(12, paddedJsonLength, true);
  newView.setUint32(16, 0x4E4F534A, true);
  newBytes.set(jsonBytes, 20);
  for (let i = 0; i < padding; i++) {
    newBytes[20 + jsonBytes.length + i] = 0x20;
  }
  
  if (binaryChunkData && binaryChunkData.length > 0) {
    const binOffset = 20 + paddedJsonLength;
    const binPaddedLength = newBinaryPaddedLength;
    newView.setUint32(binOffset, binPaddedLength, true);
    newView.setUint32(binOffset + 4, 0x004E4942, true);
    newBytes.set(binaryChunkData, binOffset + 8);
    for (let i = 0; i < binPaddedLength - binaryLength; i++) {
      newBytes[binOffset + 8 + binaryLength + i] = 0;
    }
  }
  
  console.log('[fixGLB] GLB 纹理修复完成');
  return newBuffer;
}
