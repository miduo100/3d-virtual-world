/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// 移动端触控：十字方向键（按钮语义）+ 动作按钮
// 【2026-12-17 十字方向键·按钮语义】按 _摇杆调试/摇杆操控优化规划_v3_十字方向_20261217.md 落地：
// 盘面四向——上=前进 下=后退 左/右=原地转；方向在按下瞬间锁定、滑动不换向（真按钮，非滑钮）。
// 位移精度=按住时长：走 70% 基速、转 120°/s、松手即停。斜向不做（斜推按主导轴归四向）。
// 取代 12-16 的「标准模式」齿轮累加（targetYaw/lastTheta 那套已下线）。
class MobileControls {
  constructor() {
    this.enabled = false;
    this.joystickActive = false;
    this.joystickTouchId = null; // 方向盘手指的 identifier（多指时必须认自己那根）
    this.joystickStartX = 0;
    this.joystickStartY = 0;

    // 十字方向键状态（player.js.handleJoystickDpad 每帧消费）
    this.dpad = {
      dir: 0,       // 0=无 1=上(前进) 2=下(后退) 3=左(原地左转) 4=右(原地右转)
      pressSeq: 0,  // 每次按下 +1；player 用它识别「新的一次按」重置起步斜坡
      sprint: false // 【12-17】前进键按住后上拉超阈值 → 加速（等同冲刺⚡），拉回退出
    };
    // 参数（与演示页 CFG.dpad 一致，2026-12-17 用户拍板）
    this.DPAD_WALK = 0.70;   // 前进/后退 = 基速 70%
    this.DPAD_TURN = 120;    // 原地转速 °/s
    this.DPAD_DEAD = window.MobileDpad.DEAD_ZONE;   // 中心死区（半径比）
    // 加速线（可视阈值，12-17 草图定稿）：手指越过线=加速，回落 6px 退出
    // 线固定在圆心上方 2.0R（盘外，「加速」字压在线上）；仅按住前进键时显示
    this.DPAD_SPRINT_LINE = window.MobileDpad.SPRINT_LINE;
    this.DPAD_SPRINT_EXIT_GAP = 6;
    this._dpadLineY = 0;     // 加速线的屏幕 Y（按下时按容器中心换算）

    // 触摸相机控制
    this.touchCameraActive = false;
    this.touchCameraLastX = 0;
    this.touchCameraLastY = 0;
    this.touchCameraSensitivity = 0.008; // 滑屏灵敏度：改单链写入后按标称值补回（原 0.005 实际被两条监听各写一次=0.01）

    // DOM元素
    this.joystickContainer = null;
    this.joystickCanvas = null;
    this.jumpButton = null;
    this.cameraToggleButton = null;
    this.turnLeftButton = null;
    this.turnRightButton = null;

    // 检测是否是移动设备
    this.isMobile = this.detectMobile();

    if (this.isMobile) {
      this.init();
    }
  }

  detectMobile() {
    // 检测是否是移动设备
    const userAgent = navigator.userAgent || navigator.vendor || window.opera;
    return /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini/i.test(userAgent.toLowerCase())
           || (window.innerWidth <= 768);
  }

  init() {
    console.log('📱 初始化移动端控制');
    this.createJoystick();
    this.createButtons();
    this.touchControls = [this.joystickContainer, this.jumpButton, this.cameraToggleButton,
      this.sprintButton, this.turnLeftButton, this.turnRightButton];
    this.setupTouchEvents();
    this.enabled = true;

    // 应用 UI 配置到刚创建的控件
    this.applyUIControlConfig();
  }

  /**
   * 应用 UI 控件管理器的配置
   */
  applyUIControlConfig() {
    if (window.uiControlManager) {
      const mobileControls = ['mobile_joystick', 'mobile_jump_btn', 'mobile_sprint_btn', 'mobile_camera_toggle_btn', 'mobile_turn_left_btn', 'mobile_turn_right_btn'];
      mobileControls.forEach(controlId => {
        if (window.uiControlManager.getControlConfig) {
          window.uiControlManager.applyControl(controlId);
        }
      });
      // 后台可能改了尺寸，重画一次盘面
      this._drawDpad();
    }
  }

  createJoystick() {
    // 方向盘容器（id 不变：uiControlManager / index.html 的 CSS 都引用 #mobile-joystick）
    this.joystickContainer = document.createElement('div');
    this.joystickContainer.id = 'mobile-joystick';
    this.joystickContainer.className = 'g-dpad';
    this.joystickContainer.style.cssText = `
      position: fixed;
      left: 24px;
      bottom: 100px;
      width: 150px;
      height: 150px;
      z-index: 1000;
      pointer-events: auto;
      touch-action: none;
    `;

    // 盘面绘制层（十字分区/图标/按下高亮都在这层；pointer-events 关掉让触摸直达容器）
    this.joystickCanvas = document.createElement('canvas');
    this.joystickContainer.appendChild(this.joystickCanvas);
    document.body.appendChild(this.joystickContainer);
    this._drawDpad();
    // 异步加载和横竖屏切换均可能更新尺寸，重绘后加速线仍与触控坐标吻合。
    if (window.ResizeObserver) {
      this._padObserver = new ResizeObserver(() => this._drawDpad());
      this._padObserver.observe(this.joystickContainer);
    }
    window.addEventListener('genesis:locale', () => this._drawDpad());
  }

  createButtons() {
    // 创建跳跃按钮（右下角，技能栏在其上方，z-index:1000避免遮挡技能HUD:1500）
    this.jumpButton = document.createElement('button');
    this.jumpButton.id = 'mobile-jump-btn';
    this.jumpButton.innerHTML = '⬆️';
    this.jumpButton.style.cssText = `
      position: fixed;
      right: 24px;
      bottom: 24px;
      width: 70px;
      height: 70px;
      background: rgba(0, 255, 0, 0.3);
      border: 3px solid #00ff00;
      border-radius: 50%;
      color: white;
      font-size: 32px;
      z-index: 1000;
      pointer-events: auto;
      touch-action: none;
      cursor: pointer;
      box-shadow: 0 0 15px rgba(0, 255, 0, 0.5);
    `;
    document.body.appendChild(this.jumpButton);

    // 创建视角切换按钮（跳跃按钮左侧）
    this.cameraToggleButton = document.createElement('button');
    this.cameraToggleButton.id = 'mobile-camera-toggle-btn';
    this.cameraToggleButton.innerHTML = '📷';
    this.cameraToggleButton.style.cssText = `
      position: fixed;
      right: 110px;
      bottom: 24px;
      width: 60px;
      height: 60px;
      background: rgba(0, 255, 255, 0.3);
      border: 3px solid #00ffff;
      border-radius: 50%;
      color: white;
      font-size: 28px;
      z-index: 1000;
      pointer-events: auto;
      touch-action: none;
      cursor: pointer;
      box-shadow: 0 0 15px rgba(0, 255, 255, 0.5);
    `;
    document.body.appendChild(this.cameraToggleButton);

    // 冲刺按钮（视角切换按钮左侧）
    this.sprintButton = document.createElement('button');
    this.sprintButton.id = 'mobile-sprint-btn';
    this.sprintButton.innerHTML = '⚡';
    this.sprintButton.style.cssText = `
      position: fixed;
      right: 186px;
      bottom: 24px;
      width: 60px;
      height: 60px;
      background: rgba(255, 255, 0, 0.3);
      border: 3px solid #ffff00;
      border-radius: 50%;
      color: white;
      font-size: 28px;
      z-index: 1000;
      pointer-events: auto;
      touch-action: none;
      cursor: pointer;
      box-shadow: 0 0 15px rgba(255, 255, 0, 0.5);
    `;
    document.body.appendChild(this.sprintButton);

    // 左转按钮（右侧按钮区上方，等效桌面端 Q 键）
    // 图标：椭圆转向箭头 ↺（◀▶ 像"平移"，语义是"原地转身"，2026-12-17 用户指出）
    this.turnLeftButton = document.createElement('button');
    this.turnLeftButton.id = 'mobile-turn-left-btn';
    this.turnLeftButton.style.cssText = `
      position: fixed;
      right: 110px;
      bottom: 180px;
      width: 50px;
      height: 50px;
      background: rgba(0, 255, 255, 0.25);
      border: 2px solid #00ffff;
      border-radius: 50%;
      color: #00ffff;
      z-index: 1000;
      pointer-events: auto;
      touch-action: none;
      cursor: pointer;
      box-shadow: 0 0 10px rgba(0, 255, 255, 0.4);
    `;
    this.turnLeftButton.appendChild(this._makeTurnIcon(false));
    document.body.appendChild(this.turnLeftButton);

    // 右转按钮（左转按钮右侧，等效桌面端 E 键）
    this.turnRightButton = document.createElement('button');
    this.turnRightButton.id = 'mobile-turn-right-btn';
    this.turnRightButton.style.cssText = `
      position: fixed;
      right: 24px;
      bottom: 180px;
      width: 50px;
      height: 50px;
      background: rgba(0, 255, 255, 0.25);
      border: 2px solid #00ffff;
      border-radius: 50%;
      color: #00ffff;
      z-index: 1000;
      pointer-events: auto;
      touch-action: none;
      cursor: pointer;
      box-shadow: 0 0 10px rgba(0, 255, 255, 0.4);
    `;
    this.turnRightButton.appendChild(this._makeTurnIcon(true));
    document.body.appendChild(this.turnRightButton);

    for (const [button, label] of [
      [this.jumpButton, '跳跃'], [this.sprintButton, '冲刺'],
      [this.cameraToggleButton, '切换视角'], [this.turnLeftButton, '左转'], [this.turnRightButton, '右转']
    ]) {
      PlayerText.bind(button, label, 'title');
    }
  }

  /**
   * 转向按钮图标：小画布画椭圆转向箭头（与方向盘同一套画法）
   */
  _makeTurnIcon(cw) {
    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 32;
    c.style.cssText = 'pointer-events:none;vertical-align:middle;';
    window.MobileDpad.drawTurnArrow(c.getContext('2d'), 16, 16, cw, '#00e5ff', 1.35);
    return c;
  }

  setupTouchEvents() {
    // 方向盘触摸事件（按 identifier 归属：多指时只认落在方向盘上的那根手指）
    this.joystickContainer.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (this.joystickTouchId !== null) return;
      const t = e.changedTouches[0];
      if (!t) return;
      this.joystickTouchId = t.identifier;
      this.handleJoystickStart(t);
    });

    this.joystickContainer.addEventListener('touchmove', (e) => {
      e.preventDefault();
      // 按钮语义：滑动不换向（方向在 touchstart 锁定）。
      // 唯一的手势例外：前进键按住上拉超阈值 → 加速（2026-12-17 用户要）
      const t = this._findTouch(e.touches, this.joystickTouchId);
      if (t) this.handleJoystickMove(t);
    });

    this.joystickContainer.addEventListener('touchend', (e) => {
      e.preventDefault();
      // 只有方向盘手指抬起才结束，滑屏手指抬起不应松开按钮
      if (this._findTouch(e.changedTouches, this.joystickTouchId)) {
        this.joystickTouchId = null;
        this.handleJoystickEnd();
      }
    });

    this.joystickContainer.addEventListener('touchcancel', (e) => {
      if (this._findTouch(e.changedTouches, this.joystickTouchId)) {
        this.joystickTouchId = null;
        this.handleJoystickEnd();
      }
    });

    // 按住型按钮只切换状态，不覆盖后台配置的底色。异常取消也要释放按键。
    const bindHold = (button, key) => {
      const setPressed = pressed => {
        KEYS[key] = pressed;
        button.classList.toggle('g-pressed', pressed);
      };
      const release = (e) => {
        if (e.cancelable) e.preventDefault();
        if (!e.targetTouches?.length) setPressed(false);
      };
      button.addEventListener('touchstart', (e) => {
        e.preventDefault();
        setPressed(true);
      }, { passive: false });
      button.addEventListener('touchend', release);
      button.addEventListener('touchcancel', release);
    };
    bindHold(this.jumpButton, 'space');
    bindHold(this.sprintButton, 'shift');
    bindHold(this.turnLeftButton, 'q');
    bindHold(this.turnRightButton, 'e');

    // 视角切换按钮
    this.cameraToggleButton.addEventListener('touchstart', (e) => {
      e.preventDefault();
      GAME_STATE.cameraMode = GAME_STATE.cameraMode === 'first-person' ? 'third-person' : 'first-person';
      const modeText = GAME_STATE.cameraMode === 'first-person' ? PlayerText.t("第一视角") : PlayerText.t("第三视角");
      if (typeof UI !== 'undefined' && UI.addChatMessage) {
        UI.addChatMessage(PlayerText.t("系统"), `${PlayerText.t("已切换到")}${modeText}`);
      }
      this.cameraToggleButton.classList.add('g-pressed');
      clearTimeout(this._cameraFeedback);
      this._cameraFeedback = setTimeout(() => this.cameraToggleButton.classList.remove('g-pressed'), 200);
    });

    // 画面滑屏控制相机（2026-11-24 重做：按 identifier 归属，单指/双指都可用）
    // 为什么要重做：原实现只登记「起手位置在屏幕右半屏」的触摸，左手按方向盘时右手从中间起滑就完全不登记；
    // 而 main.js 里另一条同名监听又用 e.touches.length === 1 把双指情形整体挡掉，两者叠加 = 视角转不动。
    // 现在全局只有这一条链：谁先落在 canvas 上谁就是相机手指，直到它自己抬起为止。
    const canvas = document.getElementById('canvas');
    if (canvas) {
      let camTouchId = null;   // 正在驱动相机的触摸点 identifier
      let camLastX = 0;
      let camLastY = 0;
      let camFirstMove = true;

      canvas.addEventListener('touchstart', (e) => {
        // 已有相机手指在用时，后来的手指不抢控制权（避免双指瞬间跳视角）
        if (camTouchId !== null) return;
        const t = e.changedTouches[0];
        if (!t) return;
        // 方向盘和按钮都是独立 DOM，落在它们上面的触摸不会到这里；
        // 能进到 canvas 的就是「滑屏看四周」的那根手指。
        camTouchId = t.identifier;
        camLastX = t.clientX;
        camLastY = t.clientY;
        camFirstMove = true;
        MOUSE.isDragging = true;  // 第三人称「不拖拽时俯仰自动回水平」依赖这个标志
      }, { passive: true });

      canvas.addEventListener('touchmove', (e) => {
        if (camTouchId === null) return;
        const t = this._findTouch(e.touches, camTouchId);
        if (!t) {
          // 自愈：相机手指已不在屏幕上（部分浏览器双指同时抬起时 changedTouches 只报一根）
          camTouchId = null;
          MOUSE.isDragging = false;
          return;
        }
        e.preventDefault();
        if (camFirstMove) {          // 跳过第一次 move，避免按下瞬间跳变
          camLastX = t.clientX;
          camLastY = t.clientY;
          camFirstMove = false;
          return;
        }
        const deltaX = t.clientX - camLastX;
        const deltaY = t.clientY - camLastY;
        camLastX = t.clientX;
        camLastY = t.clientY;
        // 过滤异常跳变，阈值与桌面端 mousemove 的 maxDelta 一致
        if (Math.abs(deltaX) > 100 || Math.abs(deltaY) > 100) return;

        MOUSE.targetRotationY -= deltaX * this.touchCameraSensitivity;
        if (GAME_STATE.cameraMode === 'first-person') {
          MOUSE.targetRotationX -= deltaY * this.touchCameraSensitivity;
        } else {
          MOUSE.targetRotationX += deltaY * this.touchCameraSensitivity;
        }
        MOUSE.targetRotationX = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, MOUSE.targetRotationX));
      }, { passive: false });

      const endCameraTouch = (e) => {
        if (camTouchId === null) return;
        // 只有相机手指自己抬起才收尾：抬方向盘手指不能把滑屏状态一起清掉
        // e.touches.length === 0 兜底双指同时抬起（此时 changedTouches 未必包含相机手指）
        if (e.touches.length === 0 || this._findTouch(e.changedTouches, camTouchId)) {
          camTouchId = null;
          MOUSE.isDragging = false;
        }
      };
      canvas.addEventListener('touchend', endCameraTouch);
      canvas.addEventListener('touchcancel', endCameraTouch);
    }
  }

  /**
   * 在 TouchList 里按 identifier 找指针对应的触摸点
   * 多指场景下不能用 touches[0]，否则会认成另一根手指
   */
  _findTouch(list, id) {
    if (id === null || id === undefined || !list) return null;
    for (let i = 0; i < list.length; i++) {
      if (list[i].identifier === id) return list[i];
    }
    return null;
  }

  /**
   * 十字方向键状态（player.js.handleJoystickDpad 每帧读取）
   * dir: 0=无 1=上(前进) 2=下(后退) 3=左(原地左转) 4=右(原地右转)
   */
  getDpadInput() {
    return this.dpad;
  }

  /**
   * 四向判定（纯四向，斜向不做——斜推按主导轴归类，2026-12-17 用户拍板）
   * 死区内=0；|ny|≥|nx| 归上下，否则归左右
   */
  _dpadDirFrom(nx, ny) {
    if (Math.hypot(nx, ny) <= this.DPAD_DEAD) return 0;
    if (Math.abs(ny) >= Math.abs(nx)) return ny > 0 ? 1 : 2;
    return nx > 0 ? 4 : 3;
  }

  /**
   * 按下瞬间：锁定方向（按钮语义，滑动不换向）+ 写对应键
   * 键位映射与桌面键盘同构：上/下=W/S（走），左/右=Q/E（转）——第一人称/飞行模式直接吃 KEYS
   */
  handleJoystickStart(touch) {
    this.joystickActive = true;
    const rect = this.joystickContainer.getBoundingClientRect();
    this.joystickStartX = rect.left + rect.width / 2;
    this.joystickStartY = rect.top + rect.height / 2;
    // R 与 _drawDpad 同一口径（内容区半径−2）：触发线的屏幕位置必须和画出来的线严丝合缝
    const R = Math.min(this.joystickContainer.clientWidth || 150, this.joystickContainer.clientHeight || 150) / 2 - 2;

    const nx = (touch.clientX - this.joystickStartX) / R;
    const ny = -(touch.clientY - this.joystickStartY) / R;
    this.dpad.dir = this._dpadDirFrom(nx, ny);
    this.dpad.pressSeq++;
    // 加速线（固定 2.0R，盘外上方）的屏幕位置；区域语义：按下时拇指已在线上方 → 立即加速
    this._dpadLineY = this.joystickStartY - this.DPAD_SPRINT_LINE * R;
    this.dpad.sprint = (this.dpad.dir === 1) && (touch.clientY <= this._dpadLineY);

    if (this.dpad.dir !== 0) {
      // 对向键互斥（w/s 同时为真会抵消；q/e 同理）
      if (this.dpad.dir === 1) { KEYS.w = true; KEYS.s = false; }
      else if (this.dpad.dir === 2) { KEYS.s = true; KEYS.w = false; }
      else if (this.dpad.dir === 3) { KEYS.q = true; KEYS.e = false; }
      else if (this.dpad.dir === 4) { KEYS.e = true; KEYS.q = false; }
    }
    this._drawDpad();
  }

  /**
   * 滑动处理：按钮语义下滑动**不换向**；唯一手势 = 前进键上拉越过加速线 → 加速
   * （线固定在圆心上方 2.0R；越过触发 / 回落 6px 退出）
   */
  handleJoystickMove(touch) {
    if (this.dpad.dir !== 1) {
      if (this.dpad.sprint) { this.dpad.sprint = false; this._drawDpad(); }
      return;
    }
    const was = this.dpad.sprint;
    if (was) {
      if (touch.clientY > this._dpadLineY + this.DPAD_SPRINT_EXIT_GAP) this.dpad.sprint = false;
    } else {
      if (touch.clientY <= this._dpadLineY) this.dpad.sprint = true;
    }
    if (was !== this.dpad.sprint) this._drawDpad();
  }

  handleJoystickEnd() {
    this.joystickActive = false;
    // 只清本方向的键，不误伤同时按着的右手按钮（转向按钮可能正按着）
    if (this.dpad.dir === 1) KEYS.w = false;
    else if (this.dpad.dir === 2) KEYS.s = false;
    else if (this.dpad.dir === 3) KEYS.q = false;
    else if (this.dpad.dir === 4) KEYS.e = false;
    this.dpad.dir = 0;
    this.dpad.sprint = false;
    this._drawDpad();
  }

  _drawDpad() {
    window.MobileDpad.draw(this.joystickCanvas, {
      dir: this.dpad.dir, sprint: this.dpad.sprint,
      deadZone: this.DPAD_DEAD, sprintLine: this.DPAD_SPRINT_LINE
    });
  }

  // 用 hidden 记录因窗口尺寸临时隐藏的状态。配置管理器单独负责 display，
  // 避免切换回手机时误显示被管理员隐藏的按钮，或异步刷新将它们带到桌面。
  hide() {
    for (const el of this.touchControls) el.hidden = true;
  }

  show() {
    for (const el of this.touchControls) el.hidden = false;
  }
}

// 初始化移动控制（在页面加载时自动创建）
let mobileControls = null;

// 【2026-10-24】改在 DOMContentLoaded 启动：window.load 可能被第三方扩展/外部资源挂起而永不触发
function bootMobileControls() {
  mobileControls = new MobileControls();

  // 监听窗口大小变化，动态显示/隐藏控制
  window.addEventListener('resize', () => {
    if (mobileControls) {
      const isMobile = mobileControls.detectMobile();
      if (mobileControls.isMobile === isMobile) return;
      mobileControls.isMobile = isMobile;
      if (isMobile && !mobileControls.enabled) {
        mobileControls.init();
      } else if (isMobile) {
        mobileControls.show();
      } else if (mobileControls.enabled) {
        mobileControls.hide();
      }
    }
  });
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootMobileControls, { once: true });
} else {
  bootMobileControls();
}
