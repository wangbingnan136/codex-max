  function installCodexPlusNavigationEntries() {
    if (installCodexPlusRailNavigation()) {
      detachCodexPlusSidebarNavigation();
      // 拓展入口跟着内置入口一起补。冷启动时内置入口常由启动补扫装上，那条路径
      // 不走完整 scan；拓展入口若只在 scan 里补，页面空闲时会一直缺失。
      // 内部靠 id 幂等，每轮调用不会重复插入。
      refreshCodexPlusRailNavigation();
      return;
    }
    removeCodexPlusRailNavigation();
    installCodexPlusSidebarNavigation();
    // 没有图标栏时拓展入口跟在侧栏的 codex-max 行后面，同样每轮补。
    refreshCodexPlusRailNavigation();
  }
