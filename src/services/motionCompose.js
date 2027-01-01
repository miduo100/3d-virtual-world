'use strict';

const { Bone, Skeleton, SkinnedMesh } = require('three');
const { animationGLB } = require('../../public/js/motionStudio/engine');
const PoseClip = require('../../public/js/motionStudio/poseClip');

// The MCP tool may retime transitions. The saved transforms, order, first
// pose and optional recovery always come from the same immutable task.
async function buildClip(poses, { segments } = {}) {
  if (segments !== undefined) {
    if (!Array.isArray(segments) || segments.length !== poses?.frames?.length - 1) {
      throw new Error('每两个相邻姿势对应一个过渡，请核对过渡数量。');
    }
    const frames = poses.frames.map((frame, i) => {
      if (!i) return frame;
      const segment = segments[i - 1];
      if (!segment || typeof segment !== 'object' || Array.isArray(segment) ||
          Object.keys(segment).some(key => key !== 'duration' && key !== 'curve')) {
        throw new Error('每个过渡只允许设置时长和曲线。');
      }
      return { ...frame, duration: segment.duration, curve: segment.curve };
    });
    poses = { ...poses, frames };
  }
  const clip = PoseClip.clip(poses);
  // The GLB writer needs only named joints. The actual hierarchy, offsets and
  // skin remain in the user's avatar. No model fetch, texture or renderer.
  const rig = new SkinnedMesh();
  rig.bind(new Skeleton(poses.boneNames.map(name => {
    const joint = new Bone();
    joint.name = name;
    return joint;
  })));
  return Buffer.from(await animationGLB(clip, rig).arrayBuffer());
}

module.exports = { buildClip };
