/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * 动画重定向辅助模块
 * 
 * 功能：处理"含有皮肤"的动画文件，自动重定向骨骼名称
 * 
 * 问题场景：
 * - 用户上传的动画GLB文件包含SkinnedMesh（带骨骼的模型）和动画数据
 * - 动画中的骨骼名称（如 mixamorigHips）与角色模型的骨骼名称（如 Hips）不匹配
 * - 导致动画无法正确驱动角色模型
 * 
 * 解决方案：
 * - 检测动画来源平台和目标模型平台
 * - 调用 BoneAdapter.retargetAnimationClip 进行骨骼名称重映射
 * 
 * 使用方式：
 *   clip = window.AnimRetargetHelper.processAnimClip(clip, model, type);
 */

(function() {
  'use strict';

  /**
   * 处理动画clip，进行骨骼重定向
   * 
   * @param {THREE.AnimationClip} clip - 动作文件的动画clip
   * @param {THREE.Object3D} targetModel - 目标角色模型
   * @param {string} type - 动画类型（idle/walk/run等）
   * @returns {THREE.AnimationClip} 处理后的clip（可能已被重定向）
   */
  function processAnimClip(clip, targetModel, type) {
    // 参数验证
    if (!clip) {
      console.warn('[AnimRetarget] clip为空，跳过处理');
      return clip;
    }

    if (!targetModel) {
      console.warn('[AnimRetarget] targetModel为空，跳过重定向');
      return clip;
    }

    // 检查 BoneAdapter 是否可用
    if (!window.BoneAdapter) {
      console.warn('[AnimRetarget] BoneAdapter 未加载，跳过重定向');
      return clip;
    }

    try {
      // 检测动画来源平台（根据骨骼命名格式）
      const sourcePlatform = window.BoneAdapter.detectAnimSourcePlatform(clip);
      
      // 检测目标模型平台（根据骨骼命名格式）
      const targetPlatform = window.BoneAdapter.detectModelPlatform(targetModel);

      // 如果无法识别来源平台，跳过重定向
      if (sourcePlatform === 'unknown') {
        console.log(`[AnimRetarget] ${type}: 无法识别动画来源平台，保持原始骨骼名称`);
        return clip;
      }

      // 如果无法识别目标平台，跳过重定向
      if (!targetPlatform || targetPlatform.length === 0) {
        console.log(`[AnimRetarget] ${type}: 无法识别目标模型平台，保持原始骨骼名称`);
        return clip;
      }

      const targetPlatformId = targetPlatform[0].platform;

      // 如果平台相同，无需重定向
      if (sourcePlatform === targetPlatformId) {
        console.log(`[AnimRetarget] ${type}: 动画与目标模型骨骼格式相同（同为 ${sourcePlatform}），无需重定向`);
        return clip;
      }

      // 平台不同，需要重定向
      console.log(`[AnimRetarget] ${type}: 检测到骨骼平台不匹配，准备重定向`);
      console.log(`  来源平台: ${sourcePlatform}`);
      console.log(`  目标平台: ${targetPlatformId}`);

      // 调用 BoneAdapter 进行动画重定向
      const remappedClip = window.BoneAdapter.retargetAnimationClip(
        clip,
        sourcePlatform,
        targetModel
      );

      // 如果重定向成功（返回了新的clip）
      if (remappedClip && remappedClip !== clip) {
        console.log(`✅ [AnimRetarget] ${type} 动画重定向成功: ${sourcePlatform} → ${targetPlatformId}`);
        return remappedClip;
      } else {
        console.log(`[AnimRetarget] ${type}: 重定向返回相同clip，保持原始`);
        return clip;
      }

    } catch (e) {
      // 重定向失败，使用原始clip（不阻塞功能）
      console.warn(`⚠️ [AnimRetarget] ${type} 重定向过程中出错，使用原始动画:`, e.message);
      return clip;
    }
  }

  /**
   * 获取骨骼重定向的调试信息
   * 
   * @param {THREE.AnimationClip} clip - 动画clip
   * @param {THREE.Object3D} model - 角色模型
   * @returns {Object} 调试信息
   */
  function getDebugInfo(clip, model) {
    const info = {
      clipName: clip ? clip.name : 'N/A',
      trackCount: clip ? clip.tracks.length : 0,
      sourcePlatform: 'unknown',
      targetPlatform: 'unknown',
      needsRetarget: false
    };

    if (!clip || !model || !window.BoneAdapter) {
      return info;
    }

    try {
      info.sourcePlatform = window.BoneAdapter.detectAnimSourcePlatform(clip);
      const targetPlatform = window.BoneAdapter.detectModelPlatform(model);
      info.targetPlatform = targetPlatform && targetPlatform.length > 0 
        ? targetPlatform[0].platform 
        : 'unknown';
      info.needsRetarget = info.sourcePlatform !== 'unknown' && 
                           info.sourcePlatform !== info.targetPlatform;
    } catch (e) {
      console.warn('[AnimRetarget] 获取调试信息失败:', e);
    }

    return info;
  }

  // 同一个 Mixamo 导出文件可能带上之前的多个动作，名称仅有 .001、.002 等编号。
  // 以角色自身的 +Z 前向为准。用首尾髋骨的水平朝向差区分左右转，排除挥剑时的短暂扭腰。
  function selectClip(clips, type) {
    const fallback = clips?.[0];
    if (!fallback || clips.length === 1 || (type !== 'turn_left' && type !== 'turn_right')) return fallback;
    const sign = type === 'turn_left' ? 1 : -1;
    function heading(v, i) {
      const x = v[i], y = v[i+1], z = v[i+2], w = v[i+3];
      return Math.atan2(2 * (x*z + w*y), 1 - 2 * (x*x + y*y));
    }
    for (const clip of clips) {
      const hips = clip.tracks.find(t => /(?:hips|pelvis)\]?\.quaternion$/i.test(t.name));
      if (!hips || hips.times.length < 2 || hips.values.length !== hips.times.length * 4) continue;
      const delta = heading(hips.values, hips.values.length - 4) - heading(hips.values, 0);
      const turn = sign * Math.atan2(Math.sin(delta), Math.cos(delta));
      // 忽略小幅摆动和方向不明确的掉头。无把握时仍按原来的顺序播放。
      if (turn >= Math.PI / 6 && turn <= 5 * Math.PI / 6) return clip;
    }
    return fallback;
  }

  // 外部动作只借用骨骼姿态。保留目标模型的骨长，避免把不同单位的关节位移写进蒙皮。
  function prepareExternalClip(clip, model, type) {
    const mapped = processAnimClip(clip, model, type) || clip;
    mapped.tracks = mapped.tracks.filter(t => !t.name.endsWith('.position'));
    window.AnimConventionCompensator?.processClip(mapped, model, type);
    return mapped;
  }

  // 导出到全局
  window.AnimRetargetHelper = {
    selectClip,
    prepareExternalClip,
    processAnimClip: processAnimClip,
    getDebugInfo: getDebugInfo
  };

  console.log('✅ [AnimRetarget] 动画重定向辅助模块已加载');
})();
