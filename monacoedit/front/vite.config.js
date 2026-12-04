import { defineConfig } from 'vite';

export default defineConfig({
  ///页面通过 http://editor.local/index.html 加载，资源必须用相对路径
  base: './',
  build: {
    ///与 CEF 101（Chromium 101）保持一致，避免生成过高版本的语法/API
    target: 'chrome101',
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4096,
  },
});
