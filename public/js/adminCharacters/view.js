// Only template names, form options and translated static labels belong in this view.
const RoleView = (() => {
  const {$,tr,select,access,roles} = RoleUI;
  const tabs={
    info:['资料与模型','Profile & model','M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10'],
    bones:['骨骼绑定','Bones','M5 12a3 3 0 0 0 0 6 3 3 0 0 0 6 0l7-7a3 3 0 0 0 0-6 3 3 0 0 0-6 0z'],
    calibration:['模型校准','Calibration','M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0M12 1v6m0 10v6M1 12h6m10 0h6M10 12h4'],
    weapon:['武器装配','Weapon','M9 17 21 5V2h-4L6 14m-2-3 9 9M3 21l5-5'],
    anims:['动作配置','Motions','M3 7h18v14H3zM3 7l-1-4 18-2 1 5M8 3l3 4m3-5 3 4M10 11v6l5-3z'],
    sounds:['声音配置','Sounds','M2 10v4m5-8v12m5-16v20m5-16v12m5-8v4']
  };
  const name=tab=>tr(...tabs[tab]);
  const icon=path=>`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${path}"/></svg>`;
  const txt=(zh,en)=>`<span data-rc-zh="${zh}" data-rc-en="${en}">${zh}</span>`;
  const nav=Object.entries(tabs).map(([key,[zh,en,path]])=>`
    <button type="button" id="tmpl-sub-btn-${key}" data-tab="${key}" aria-pressed="false">${icon(path)}${txt(zh,en)}</button>`).join('');
  const joints=[['root','根骨骼','Root'],['rightHand','右手骨','Right hand'],['camera','摄像机','Camera']];
  const rotation=['X','Y','Z'].map(axis=>`
    <div class="rc-rotation"><label for="socketRot${axis}">${axis}</label>
      <button onclick="stepSocketRot('${axis}',-1)" aria-label="${axis} −1°">−</button>
      <input type="range" id="socketRot${axis}" min="-180" max="180" step="1" value="${axis==='Z'?90:0}" oninput="onSocketRotSlider()">
      <button onclick="stepSocketRot('${axis}',1)" aria-label="${axis} +1°">+</button>
      <output id="socketRot${axis}V">${axis==='Z'?90:0}°</output>
    </div>`).join('');
  $('templateModal').innerHTML=`
    <section class="rc-shell" role="dialog" aria-modal="true" aria-labelledby="tmplModalTitle">
      <header>
        <button class="rc-back" id="rc-back" type="button">← ${txt('模板库','Library')}</button>
        <h2 id="tmplModalTitle"></h2>
        <span id="rc-meta" class="rc-muted"></span>
        <button id="rc-close" aria-label="Close" type="button">×</button>
      </header>
      <input type="hidden" id="tmpl-id">
      <div class="rc-work">
        <nav class="rc-nav">${nav}</nav>
        <section class="rc-stage" aria-label="3D">
          <div id="rc-preview"></div>
          <div id="bone-preview" hidden>
            <div id="bone-canvas-wrap">
              <canvas id="bone-canvas"></canvas>
              <div id="bone-popup" style="display:none">
                <strong id="bone-popup-name"></strong>
                ${joints.map(([id,zh,en])=>`<button class="bone-assign-btn" onclick="assignBone('${id}')">${txt(zh,en)}</button>`).join('')}
                <button class="bone-assign-btn" onclick="assignBone(null)">${txt('清除标记','Clear marker')}</button>
                <button class="bone-assign-btn" onclick="closeBonePopup()">${txt('取消','Cancel')}</button>
              </div>
            </div>
          </div>
          <div id="calibration-preview" hidden></div>
          <div id="rc-stage-tools">
            <span id="rc-stage-hint"></span>
            <button id="rc-stop" hidden>${txt('停止动作','Stop')}</button>
            <button id="rc-skin" onclick="toggleSkeleton()" hidden>${txt('显示 / 隐藏皮肤','Toggle skin')}</button>
            <button id="rc-reset-view">${txt('重置视角','Reset view')}</button>
          </div>
        </section>
        <main class="rc-options" id="rc-options">
          <section id="tmpl-sub-info">
            <h3 id="rc-info-title"></h3>
            <div class="rc-info-fields">
              <label>${txt('模板名称 *','Template name *')}<input id="tmpl-name" type="text" autocomplete="off" required></label>
              <label>${txt('描述','Description')}<input id="tmpl-desc" type="text" autocomplete="off"></label>
              <div class="rc-pair">
                <label>${txt('使用权限','Access')}<select id="tmpl-access-level"></select></label>
                <label>${txt('角色身份','Role')}<select id="tmpl-character-role"></select></label>
              </div>
              <div class="rc-pair">
                <label>${txt('排序权重（小值优先）','Sort order (low first)')}<input id="tmpl-sort-order" type="number" min="0" step="1" value="0"></label>
                <label class="rc-check"><input type="checkbox" id="tmpl-is-default">${txt('新用户默认模板','Default for new users')}</label>
              </div>
              <label class="rc-check" id="rc-active-row"><input type="checkbox" id="rc-active">${txt('启用此模板','Enable this template')}</label>
              <label>${txt('预览图（可选）','Thumbnail (optional)')}<input type="file" id="tmpl-thumbnail" accept="image/png,image/jpeg,image/webp"></label>
              <div id="tmpl-thumb-preview"></div>
            </div>
            <div id="rc-current" class="rc-group">
              <span class="rc-muted">${txt('当前模型','Current model')}</span><strong id="tmpl-glb-current"></strong>
              <div id="rc-source"></div>
            </div>
            <button data-tab="bones" id="rc-next">${txt('配置骨骼绑定 →','Configure bones →')}</button>
          </section>
          <section id="tmpl-sub-bones" hidden>
            <h3>${txt('骨骼绑定','Bone assignments')}</h3>
            <div id="bone-no-glb-tip" class="rc-muted">${txt('内置角色无需绑定骨骼。','Built-in characters need no bone assignments.')}</div>
            <div id="bone-editor-wrap">
              <p class="rc-muted">${txt('点击模型上的骨骼节点，标记用于贴地的根骨骼、握持武器的右手或摄像机位置。','Select a joint on the model to assign the root, right hand or camera.')}</p>
              ${joints.map(([id,zh,en])=>`<div class="bone-status-row" id="bone-status-${id}"><span id="bone-dot-${id}"></span>${txt(zh,en)}<small id="bone-label-${id}"></small></div>`).join('')}
              <h4>${txt('自动识别建议','Suggested joints')}</h4><div id="bone-auto-suggestions"></div>
              <h4>${txt('全部骨骼','All bones')}</h4><div id="bone-list-panel"></div>
            </div>
          </section>
          <section id="tmpl-sub-calibration" hidden>
            <h3>${txt('模型校准','Model calibration')}</h3>
            <div class="rc-group calibration-step" data-step="3">
              <h4>${txt('1. 对齐模型中心','1. Align model center')}</h4>
              <p class="rc-muted">${txt('拖动模型，让躯干正下方对准地面十字中心。','Align the point under the torso with the floor crosshair.')}</p>
              <button onclick="lockCenterPoint()">${txt('锁定中心点','Lock center')}</button>
            </div>
            <div class="rc-group calibration-step" data-step="4">
              <h4>${txt('2. 标记地面接触点','2. Mark floor contacts')}</h4>
              <p class="rc-muted">${txt('点击双脚鞋底的最低点。再次点击红点可移除。','Click the lowest point on each sole. Click a red marker to remove it.')}</p>
              <span id="foot-contact-status"></span>
              <button onclick="clearAllContactPoints()">${txt('清除接触点','Clear contacts')}</button>
            </div>
            <div class="rc-group">
              <div class="rc-row">${txt('中心点','Center')}<output id="center-point-value"></output></div>
              <div class="rc-row">${txt('地面高度','Floor height')}<output id="ground-height-value"></output></div>
              <div class="rc-row">${txt('校准状态','Status')}<output id="calibration-status"></output></div>
            </div>
          </section>
          <section id="tmpl-sub-weapon" hidden>
            <h3>${txt('武器装配','Weapon setup')}</h3>
            <label for="tmpl-weapon-id">${txt('绑定武器（可选）','Equipped weapon (optional)')}</label>
            <div class="rc-line"><select id="tmpl-weapon-id"></select><button id="rc-reload-weapon">${txt('刷新','Refresh')}</button></div>
            <div id="rc-socket">
              <div class="rc-group calibration-step" data-step="1">
                <h4>${txt('右手骨骼','Right hand')}</h4>
                <span id="bone-from-bind-hint" class="rc-ok" style="display:none">${txt('已从骨骼绑定自动选择','Selected from bone assignments')}</span>
                <span id="bone-manual-hint" class="rc-muted">${txt('选择右手骨骼以调整挂点','Choose a joint to adjust the socket')}</span>
                <select id="right-hand-bone" onchange="selectRightHandBone()"></select>
              </div>
              <div class="rc-group calibration-step" data-step="2">
                <h4>${txt('武器插槽调整','Weapon socket')}</h4>
                <div class="rc-line">
                  <button id="socket-mode-translate" onclick="setSocketMode('translate')">${txt('平移','Move')}</button>
                  <button id="socket-mode-rotate" onclick="setSocketMode('rotate')">${txt('旋转','Rotate')}</button>
                </div>
                ${rotation}
                <button onclick="confirmWeaponSocket()">${txt('确认插槽','Confirm socket')}</button>
              </div>
            </div>
            <button id="rc-weapons-link">${txt('前往武器库管理 →','Manage weapons →')}</button>
          </section>
          <section id="tmpl-sub-anims" hidden></section><section id="tmpl-sub-sounds" hidden></section>
        </main>
        <section id="rc-create-model">
          <h3>${txt('角色模型','Character model')}</h3>
          <label id="rc-drop">
            <input type="file" id="tmpl-glb-file" accept=".glb,.gltf" aria-label="GLB / glTF">
            ${icon('M12 15V3M6 9l6-6 6 6M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4')}
            <strong id="rc-file-label"></strong>
            <span>${txt('点击选择或拖入 .glb / .gltf 文件','Click or drop a .glb / .gltf file')}</span>
          </label>
          <div id="rc-picked" class="rc-line" hidden><span id="rc-filename"></span><button id="rc-remove-file">${txt('移除','Remove')}</button></div>
          <div id="rc-create-preview" hidden></div>
          <label>${txt('模型来源平台','Source platform')}<select id="tmpl-platform-selector"></select></label>
          <p class="rc-muted" id="rc-detection" role="status"></p>
          <p class="rc-muted">${txt('选择角色基础模型。创建后再配置骨骼、校准、动作和声音。','Choose a base model. Configure bones, calibration, motions and sounds after creation.')}</p>
        </section>
      </div>
      <footer><div id="rc-feedback" role="status"></div><progress id="rc-progress" max="100" hidden></progress>
        <button id="rc-undo"></button><button id="role-save" class="rc-primary"></button>
      </footer>
    </section>`;
  function translate(){
    $('templateModal').querySelectorAll('[data-rc-zh]').forEach(el=>el.textContent=tr(el.dataset.rcZh,el.dataset.rcEn));
    select($('tmpl-access-level'),access());select($('tmpl-character-role'),roles());
    const platforms=window.getSupportedPlatforms?.()||[];
    select($('tmpl-platform-selector'),[['auto',tr('自动检测','Auto-detect')],...platforms.filter(p=>p.id!=='auto').map(p=>[p.id,p.name])]);
    $('tmpl-name').placeholder=tr('例如，森林守卫','E.g. Forest Guardian');
    $('tmpl-desc').placeholder=tr('简短描述（可选）','Short description (optional)');
  }
  return {tabs:Object.keys(tabs), name, translate};
})();
