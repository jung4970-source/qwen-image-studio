#requires -Version 5.1
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

$ErrorActionPreference = 'Continue'

$ProjectDir     = Split-Path -Parent $PSScriptRoot
$ComposeFile    = Join-Path $ProjectDir 'docker-compose.yml'
$OutputsDir     = Join-Path $ProjectDir 'data\outputs'
$PresetEnvFile  = Join-Path $ProjectDir 'models\active-preset.env'
$CloudflaredExe = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
$CloudflaredCfg = Join-Path $env:USERPROFILE '.cloudflared\config.yml'
$CloudflaredLog = Join-Path $ProjectDir 'data\cloudflared.log'
$LocalUrl       = 'http://localhost:8787'
$PublicUrl      = 'https://jig-project.xyz/make-image/'

[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Qwen-Image 2.1 Studio 컨트롤러"
        Width="520" Height="640" MinWidth="480" MinHeight="580"
        WindowStartupLocation="CenterScreen"
        Background="#0B0E16" Foreground="#EEF2FF"
        FontFamily="Malgun Gothic, Segoe UI">
  <Window.Resources>
    <Style TargetType="Button" x:Key="BaseBtn">
      <Setter Property="Foreground" Value="#EEF2FF"/>
      <Setter Property="Background" Value="#1B2234"/>
      <Setter Property="BorderBrush" Value="#303B56"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="12,9"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Bd"
                    Background="{TemplateBinding Background}"
                    BorderBrush="{TemplateBinding BorderBrush}"
                    BorderThickness="{TemplateBinding BorderThickness}"
                    CornerRadius="8"
                    Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Bd" Property="Opacity" Value="0.88"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="Bd" Property="Opacity" Value="0.45"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style TargetType="Button" x:Key="OnBtn" BasedOn="{StaticResource BaseBtn}">
      <Setter Property="Background" Value="#16A34A"/>
      <Setter Property="BorderBrush" Value="#22C55E"/>
      <Setter Property="FontSize" Value="14"/>
      <Setter Property="FontWeight" Value="Bold"/>
      <Setter Property="Padding" Value="14,12"/>
    </Style>

    <Style TargetType="Button" x:Key="OffBtn" BasedOn="{StaticResource BaseBtn}">
      <Setter Property="Background" Value="#B91C1C"/>
      <Setter Property="BorderBrush" Value="#EF4444"/>
      <Setter Property="FontSize" Value="14"/>
      <Setter Property="FontWeight" Value="Bold"/>
      <Setter Property="Padding" Value="14,12"/>
    </Style>

    <Style TargetType="Button" x:Key="AccentBtn" BasedOn="{StaticResource BaseBtn}">
      <Setter Property="Background" Value="#4F46E5"/>
      <Setter Property="BorderBrush" Value="#6366F1"/>
    </Style>
  </Window.Resources>

  <Grid Margin="18">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
    </Grid.RowDefinitions>

    <!-- Header -->
    <DockPanel Grid.Row="0" Margin="0,0,0,14">
      <StackPanel DockPanel.Dock="Left">
        <TextBlock Text="Qwen-Image 2.1 Studio" FontSize="19" FontWeight="Bold" Foreground="#F8FAFC"/>
        <TextBlock Text="로컬 이미지·영상 서버 및 Cloudflare 터널 ON/OFF 컨트롤러" FontSize="11.5" Foreground="#94A3B8" Margin="0,2,0,0"/>
      </StackPanel>
      <Button x:Name="BtnRefresh" Content="새로고침" Style="{StaticResource BaseBtn}" DockPanel.Dock="Right" Padding="10,6" FontSize="12" VerticalAlignment="Center"/>
    </DockPanel>

    <!-- Status Panel -->
    <Border Grid.Row="1" Background="#131826" BorderBrush="#252E45" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,14">
      <Grid>
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <Grid.RowDefinitions>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
        </Grid.RowDefinitions>

        <TextBlock Grid.Row="0" Grid.Column="0" Text="웹 스튜디오 (localhost:8787)" FontSize="13" VerticalAlignment="Center" Margin="0,4"/>
        <StackPanel Grid.Row="0" Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center">
          <Ellipse x:Name="DotWeb" Width="10" Height="10" Fill="#64748B" Margin="0,0,7,0"/>
          <TextBlock x:Name="TxtWeb" Text="확인 중..." FontSize="12.5" FontWeight="SemiBold" Foreground="#CBD5E1"/>
        </StackPanel>

        <TextBlock Grid.Row="1" Grid.Column="0" Text="GPU 추론 서버 (sd-server :1234)" FontSize="13" VerticalAlignment="Center" Margin="0,4"/>
        <StackPanel Grid.Row="1" Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center">
          <Ellipse x:Name="DotGpu" Width="10" Height="10" Fill="#64748B" Margin="0,0,7,0"/>
          <TextBlock x:Name="TxtGpu" Text="확인 중..." FontSize="12.5" FontWeight="SemiBold" Foreground="#CBD5E1"/>
        </StackPanel>

        <TextBlock Grid.Row="2" Grid.Column="0" Text="외부 공개 터널 (jig-project.xyz)" FontSize="13" VerticalAlignment="Center" Margin="0,4"/>
        <StackPanel Grid.Row="2" Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center">
          <Ellipse x:Name="DotTunnel" Width="10" Height="10" Fill="#64748B" Margin="0,0,7,0"/>
          <TextBlock x:Name="TxtTunnel" Text="확인 중..." FontSize="12.5" FontWeight="SemiBold" Foreground="#CBD5E1"/>
        </StackPanel>

        <TextBlock Grid.Row="3" Grid.Column="0" Text="로컬 Ollama (프롬프트/스토리보드)" FontSize="13" VerticalAlignment="Center" Margin="0,4"/>
        <StackPanel Grid.Row="3" Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center">
          <Ellipse x:Name="DotOllama" Width="10" Height="10" Fill="#64748B" Margin="0,0,7,0"/>
          <TextBlock x:Name="TxtOllama" Text="확인 중..." FontSize="12.5" FontWeight="SemiBold" Foreground="#CBD5E1"/>
        </StackPanel>

        <Border Grid.Row="4" Grid.ColumnSpan="2" Height="1" Background="#252E45" Margin="0,8,0,6"/>
        <TextBlock Grid.Row="4" Grid.Column="0" Text="현재 활성 모델 프리셋" FontSize="12" Foreground="#94A3B8" Margin="0,12,0,0"/>
        <TextBlock x:Name="TxtPreset" Grid.Row="4" Grid.Column="1" Text="-" FontSize="12.5" FontWeight="Bold" Foreground="#A5B4FC" Margin="0,12,0,0"/>
      </Grid>
    </Border>

    <!-- Master ON / OFF -->
    <Grid Grid.Row="2" Margin="0,0,0,10">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="10"/>
        <ColumnDefinition Width="*"/>
      </Grid.ColumnDefinitions>
      <Button x:Name="BtnAllOn" Grid.Column="0" Content="▶ 전체 켜기 (ON)" Style="{StaticResource OnBtn}"/>
      <Button x:Name="BtnAllOff" Grid.Column="2" Content="■ 전체 끄기 (OFF)" Style="{StaticResource OffBtn}"/>
    </Grid>

    <!-- Individual Controls -->
    <Grid Grid.Row="3" Margin="0,0,0,10">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="8"/>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="8"/>
        <ColumnDefinition Width="*"/>
      </Grid.ColumnDefinitions>
      <Button x:Name="BtnLocalOnly" Grid.Column="0" Content="로컬만 켜기" Style="{StaticResource BaseBtn}" ToolTip="외부 터널 없이 내 PC(localhost:8787) + GPU 서버만 실행"/>
      <Button x:Name="BtnToggleTunnel" Grid.Column="2" Content="터널 켜기/끄기" Style="{StaticResource BaseBtn}" ToolTip="Cloudflare 외부 공개 링크만 단독 ON/OFF"/>
      <Button x:Name="BtnSwitchPreset" Grid.Column="4" Content="모델 전환" Style="{StaticResource AccentBtn}" ToolTip="Standard ↔ Turbo 모델 프리셋 전환 후 GPU 서버 재시작"/>
    </Grid>

    <!-- Quick Open Links -->
    <Grid Grid.Row="4" Margin="0,0,0,12">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="8"/>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="8"/>
        <ColumnDefinition Width="*"/>
      </Grid.ColumnDefinitions>
      <Button x:Name="BtnOpenLocal" Grid.Column="0" Content="로컬 웹 열기" Style="{StaticResource BaseBtn}" FontSize="12"/>
      <Button x:Name="BtnOpenPublic" Grid.Column="2" Content="외부 링크 열기" Style="{StaticResource BaseBtn}" FontSize="12"/>
      <Button x:Name="BtnOpenOutputs" Grid.Column="4" Content="결과물 폴더" Style="{StaticResource BaseBtn}" FontSize="12"/>
    </Grid>

    <!-- Activity Log -->
    <Border Grid.Row="5" Background="#080A10" BorderBrush="#252E45" BorderThickness="1" CornerRadius="8" Padding="10">
      <DockPanel>
        <TextBlock DockPanel.Dock="Top" Text="실행 로그" FontSize="11.5" Foreground="#64748B" Margin="0,0,0,6"/>
        <TextBox x:Name="TxtLog" IsReadOnly="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto"
                 Background="Transparent" Foreground="#CBD5E1" BorderThickness="0"
                 FontFamily="Consolas, Malgun Gothic" FontSize="11.5"/>
      </DockPanel>
    </Border>
  </Grid>
</Window>
'@

$reader = New-Object System.Xml.XmlNodeReader $xaml
$window = [Windows.Markup.XamlReader]::Load($reader)

$BtnRefresh      = $window.FindName('BtnRefresh')
$BtnAllOn        = $window.FindName('BtnAllOn')
$BtnAllOff       = $window.FindName('BtnAllOff')
$BtnLocalOnly    = $window.FindName('BtnLocalOnly')
$BtnToggleTunnel = $window.FindName('BtnToggleTunnel')
$BtnSwitchPreset = $window.FindName('BtnSwitchPreset')
$BtnOpenLocal    = $window.FindName('BtnOpenLocal')
$BtnOpenPublic   = $window.FindName('BtnOpenPublic')
$BtnOpenOutputs  = $window.FindName('BtnOpenOutputs')
$DotWeb          = $window.FindName('DotWeb')
$TxtWeb          = $window.FindName('TxtWeb')
$DotGpu          = $window.FindName('DotGpu')
$TxtGpu          = $window.FindName('TxtGpu')
$DotTunnel       = $window.FindName('DotTunnel')
$TxtTunnel       = $window.FindName('TxtTunnel')
$DotOllama       = $window.FindName('DotOllama')
$TxtOllama       = $window.FindName('TxtOllama')
$TxtPreset       = $window.FindName('TxtPreset')
$TxtLog          = $window.FindName('TxtLog')

$script:IsBusy = $false
$script:CurrentPreset = 'standard-uncensored'
$script:TunnelRunning = $false

function Write-UiLog([string]$Message) {
  $ts = (Get-Date).ToString('HH:mm:ss')
  $window.Dispatcher.Invoke([Action]{
    $TxtLog.AppendText("[$ts] $Message`r`n")
    $TxtLog.ScrollToEnd()
  })
}

function Set-ControlsEnabled([bool]$Enabled) {
  $script:IsBusy = -not $Enabled
  $window.Dispatcher.Invoke([Action]{
    foreach ($b in @($BtnAllOn, $BtnAllOff, $BtnLocalOnly, $BtnToggleTunnel, $BtnSwitchPreset, $BtnRefresh)) {
      $b.IsEnabled = $Enabled
    }
  })
}

function Set-StatusDot($Dot, $Txt, [bool]$Online, [string]$OnText, [string]$OffText, [string]$OnColor = '#22C55E') {
  $brushConverter = New-Object System.Windows.Media.BrushConverter
  if ($Online) {
    $Dot.Fill = $brushConverter.ConvertFromString($OnColor)
    $Txt.Text = $OnText
    $Txt.Foreground = $brushConverter.ConvertFromString('#DCFCE7')
  } else {
    $Dot.Fill = $brushConverter.ConvertFromString('#475569')
    $Txt.Text = $OffText
    $Txt.Foreground = $brushConverter.ConvertFromString('#94A3B8')
  }
}

function Get-CloudflaredRunning {
  $proc = Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue
  if ($proc) { return $true }
  $svc = Get-Service -Name 'cloudflared' -ErrorAction SilentlyContinue
  if ($svc -and $svc.Status -eq 'Running') { return $true }
  return $false
}

function Test-LocalPort([int]$Port) {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $ar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    $ok = $ar.AsyncWaitHandle.WaitOne(400, $false)
    if ($ok -and $client.Connected) {
      $client.EndConnect($ar)
      $client.Close()
      return $true
    }
    $client.Close()
  } catch {}
  return $false
}

function Get-ActivePresetFromDisk {
  if (Test-Path $PresetEnvFile) {
    $line = Get-Content $PresetEnvFile -ErrorAction SilentlyContinue | Where-Object { $_ -match '^SD_PRESET=' } | Select-Object -First 1
    if ($line -match 'SD_PRESET="([^"]+)"') { return $Matches[1] }
  }
  return 'standard-uncensored'
}

function Refresh-Status {
  if ($script:IsBusy) { return }
  $webOn    = Test-LocalPort 8787
  $gpuOn    = Test-LocalPort 1234
  $ollamaOn = Test-LocalPort 11434
  $tunOn    = Get-CloudflaredRunning
  $preset   = Get-ActivePresetFromDisk

  $script:TunnelRunning = $tunOn
  $script:CurrentPreset = $preset

  Set-StatusDot $DotWeb $TxtWeb $webOn '실행 중 (ON)' '중지됨 (OFF)' '#22C55E'
  Set-StatusDot $DotGpu $TxtGpu $gpuOn '실행 중 (CUDA ON)' '중지됨 (VRAM 해제)' '#22C55E'
  Set-StatusDot $DotTunnel $TxtTunnel $tunOn '연결됨 (외부 공개 ON)' '중지됨 (로컬 격리)' '#22D3EE'
  Set-StatusDot $DotOllama $TxtOllama $ollamaOn '실행 중' '오프라인' '#38BDF8'

  if ($preset -eq 'turbo-uncensored') {
    $TxtPreset.Text = 'Turbo Uncensored (8스텝 · 고속)'
    $BtnSwitchPreset.Content = 'Standard로 전환'
  } else {
    $TxtPreset.Text = 'Standard Uncensored (Q4_K_M · 고품질)'
    $BtnSwitchPreset.Content = 'Turbo로 전환'
  }
  $BtnToggleTunnel.Content = if ($tunOn) { '터널 끄기 (격리)' } else { '터널 켜기 (공개)' }
}

$script:ActiveJob = $null

function Start-BackgroundAction([string]$Label, [scriptblock]$Work) {
  if ($script:IsBusy) { return }
  Set-ControlsEnabled $false
  Write-UiLog "$Label 시작..."

  $ps = [PowerShell]::Create()
  $null = $ps.AddScript({
    param($WorkBlock, $ComposeFile, $CloudflaredExe, $CloudflaredCfg, $CloudflaredLog, $CurrentPreset)
    $logs = New-Object System.Collections.Generic.List[string]
    try {
      & $WorkBlock $logs $ComposeFile $CloudflaredExe $CloudflaredCfg $CloudflaredLog $CurrentPreset
    } catch {
      $logs.Add("오류: $($_.Exception.Message)")
    }
    return ,$logs
  }).AddArgument($Work).AddArgument($ComposeFile).AddArgument($CloudflaredExe).AddArgument($CloudflaredCfg).AddArgument($CloudflaredLog).AddArgument($script:CurrentPreset)

  $handle = $ps.BeginInvoke()

  $poll = New-Object System.Windows.Threading.DispatcherTimer
  $poll.Interval = [TimeSpan]::FromMilliseconds(250)
  $script:ActiveJob = @{ Ps = $ps; Handle = $handle; Poll = $poll }

  $poll.Add_Tick({
    $job = $script:ActiveJob
    if ($null -eq $job) { return }
    if ($job.Handle.IsCompleted) {
      $job.Poll.Stop()
      $script:ActiveJob = $null
      try {
        $result = $job.Ps.EndInvoke($job.Handle)
        foreach ($line in $result) {
          if ($line) { Write-UiLog $line }
        }
      } catch {
        Write-UiLog "실행 예외: $($_.Exception.Message)"
      } finally {
        $job.Ps.Dispose()
        Set-ControlsEnabled $true
        Refresh-Status
      }
    }
  })
  $poll.Start()
}

# --- Button Handlers ---
$BtnRefresh.Add_Click({
  Refresh-Status
  Write-UiLog '상태를 새로고침했습니다.'
})

$BtnAllOn.Add_Click({
  Start-BackgroundAction '전체 켜기 (Docker + GPU + Cloudflare 터널)' {
    param($logs, $ComposeFile, $CloudflaredExe, $CloudflaredCfg, $CloudflaredLog)
    $out = & docker compose -f $ComposeFile --profile gpu up -d 2>&1
    $logs.Add("Docker 시작 완료: $(($out | Out-String).Trim())")

    if (Test-Path $CloudflaredExe) {
      $proc = Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue
      if (-not $proc) {
        Start-Process -FilePath $CloudflaredExe -ArgumentList @('tunnel','--config',$CloudflaredCfg,'run') -WindowStyle Hidden
        Start-Sleep -Seconds 2
        $logs.Add('Cloudflare 터널을 시작했습니다. (https://jig-project.xyz/make-image/)')
      } else {
        $logs.Add('Cloudflare 터널이 이미 실행 중입니다.')
      }
    } else {
      $logs.Add('cloudflared.exe를 찾지 못해 로컬 서버만 시작했습니다.')
    }
  }
})

$BtnAllOff.Add_Click({
  Start-BackgroundAction '전체 끄기 (터널 종료 + Docker/GPU 중지)' {
    param($logs, $ComposeFile)
    $procs = Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue
    if ($procs) {
      $procs | Stop-Process -Force -ErrorAction SilentlyContinue
      $logs.Add('Cloudflare 터널 프로세스를 종료했습니다.')
    }
    $svc = Get-Service -Name 'cloudflared' -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -eq 'Running') {
      try {
        Stop-Service -Name 'cloudflared' -ErrorAction Stop
        $logs.Add('Cloudflare Windows 서비스를 중지했습니다.')
      } catch {
        $logs.Add('참고: cloudflared Windows 서비스 중지는 관리자 권한이 필요합니다.')
      }
    }

    $out = & docker compose -f $ComposeFile --profile gpu stop 2>&1
    $logs.Add("Docker 웹/GPU 서버를 중지했습니다. (GPU VRAM 해제 완료)")
    if ($out) { $logs.Add(($out | Out-String).Trim()) }
  }
})

$BtnLocalOnly.Add_Click({
  Start-BackgroundAction '로컬 전용 모드 켜기 (터널 OFF + 웹/GPU ON)' {
    param($logs, $ComposeFile)
    $procs = Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue
    if ($procs) {
      $procs | Stop-Process -Force -ErrorAction SilentlyContinue
      $logs.Add('외부 Cloudflare 터널을 종료했습니다. (로컬 격리 모드)')
    }
    $out = & docker compose -f $ComposeFile --profile gpu up -d 2>&1
    $logs.Add('로컬 웹 스튜디오(http://localhost:8787) 및 GPU 서버를 시작했습니다.')
    if ($out) { $logs.Add(($out | Out-String).Trim()) }
  }
})

$BtnToggleTunnel.Add_Click({
  if ($script:TunnelRunning) {
    Start-BackgroundAction 'Cloudflare 터널 끄기' {
      param($logs)
      Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
      $logs.Add('Cloudflare 터널을 중지했습니다. (외부 접속 차단)')
    }
  } else {
    Start-BackgroundAction 'Cloudflare 터널 켜기' {
      param($logs, $ComposeFile, $CloudflaredExe, $CloudflaredCfg)
      if (-not (Test-Path $CloudflaredExe)) {
        $logs.Add("오류: $CloudflaredExe 를 찾을 수 없습니다.")
        return
      }
      Start-Process -FilePath $CloudflaredExe -ArgumentList @('tunnel','--config',$CloudflaredCfg,'run') -WindowStyle Hidden
      Start-Sleep -Seconds 2
      $logs.Add('Cloudflare 터널을 시작했습니다. (https://jig-project.xyz/make-image/)')
    }
  }
})

$BtnSwitchPreset.Add_Click({
  Start-BackgroundAction '모델 프리셋 전환 및 GPU 서버 재시작' {
    param($logs, $ComposeFile, $CloudflaredExe, $CloudflaredCfg, $CloudflaredLog, $CurrentPreset)
    $target = if ($CurrentPreset -eq 'turbo-uncensored') { 'standard-uncensored' } else { 'turbo-uncensored' }
    $body = "{`"activePreset`":`"$target`"}"
    try {
      $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/settings' -Method Put -ContentType 'application/json' -Body $body -TimeoutSec 5
      $logs.Add("프리셋을 [$target]로 변경했습니다.")
    } catch {
      $logs.Add("오류: 웹 스튜디오(:8787)가 켜져 있어야 프리셋을 전환할 수 있습니다. ($($_.Exception.Message))")
      return
    }
    $out = & docker restart qwen-image-sd-server 2>&1
    $logs.Add("GPU 서버를 재시작했습니다: $(($out | Out-String).Trim())")
  }
})

$BtnOpenLocal.Add_Click({ Start-Process $LocalUrl })
$BtnOpenPublic.Add_Click({ Start-Process $PublicUrl })
$BtnOpenOutputs.Add_Click({
  if (-not (Test-Path $OutputsDir)) { New-Item -ItemType Directory -Path $OutputsDir -Force | Out-Null }
  Start-Process explorer.exe $OutputsDir
})

# Auto-refresh timer (every 3 seconds)
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromSeconds(3)
$timer.Add_Tick({ Refresh-Status })
$timer.Start()

$window.Add_Loaded({
  Refresh-Status
  Write-UiLog 'Qwen-Image 2.1 Studio 컨트롤러가 준비되었습니다.'
})

$null = $window.ShowDialog()
