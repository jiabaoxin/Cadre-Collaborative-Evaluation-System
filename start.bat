@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title 干部协同评价系统

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 22.13 或更高版本。
  pause
  exit /b 1
)

if not exist ".env" copy /y ".env.example" ".env" >nul

if not exist "node_modules" (
  echo 首次运行，正在安装依赖，请保持网络连接……
  call npm install
  if errorlevel 1 goto :failed
)

if not exist "client\dist\index.html" (
  echo 正在构建系统……
  call npm run build
  if errorlevel 1 goto :failed
)

echo.
echo 系统地址：http://localhost:3000
echo 管理员：13800000000 / Admin@123456
echo 评价人：使用名单手机号 / Tr@123456
echo 请保持此窗口开启；关闭窗口将停止系统。
echo 正式使用前请修改默认密码并关闭演示验证码。
echo.
start "系统浏览器启动" /min node "scripts\open-browser.mjs"
call npm start
if errorlevel 1 goto :failed
echo.
echo 服务已停止。
pause
goto :eof

:failed
echo.
echo [错误] 安装或构建失败，请查看上方信息。
pause
exit /b 1
