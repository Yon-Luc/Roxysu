{
  description = "Roxysu (osu! Practice Companion) — NixOS dev shell + installable package";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    # Prebuilt Linux app payload from GitHub Releases (CI: desktop-linux-resources).
    # Versioned URL (not releases/latest) so Nix's tarball cache cannot keep an
    # older payload. publish.sh rewrites this after CI uploads the tarball.
    linux-resources = {
      url = "https://github.com/Yon-Luc/Roxysu/releases/download/v0.1.25/Roxysu-0.1.25-linux-x64-resources.tar.gz";
      flake = false;
    };
  };

  outputs = {
    self,
    nixpkgs,
    linux-resources,
  }: let
    system = "x86_64-linux";
    pkgs = import nixpkgs {inherit system;};

    # Libraries the prebuilt/compiled native binaries (better-sqlite3, realm)
    # need to resolve at runtime, since NixOS has no standard FHS layout.
    nativeDeps = with pkgs; [
      stdenv.cc.cc # libstdc++ — realm's native addon links against it
      zlib
      openssl
      icu # realm-js uses ICU for string/collation handling
    ];

    # Runtime libs for @gpuix/native (GPUI / Zed stack) used by apps/play.
    # The .node only DT_NEEDs libxkbcommon; Wayland/Vulkan/X11 are dlopened.
    # Without these on LD_LIBRARY_PATH, init panics with NoWaylandLib on NixOS.
    gpuixRuntimeDeps = with pkgs; [
      wayland
      libxkbcommon
      vulkan-loader
      libGL
      libglvnd
      libx11
      libxcursor
      libxrandr
      libxi
      libxext
      libxcb
      fontconfig
      freetype
      alsa-lib
      zlib
      openssl
      libffi
      python3
    ];

    runtimeLibraryPath = pkgs.lib.makeLibraryPath (nativeDeps ++ gpuixRuntimeDeps);

    # The wrapped `${electron}/bin/electron` must be used on NixOS — the raw
    # `libexec/electron/electron` binary often SIGILL's without the wrapper.
    # nixpkgs sets meta.knownVulnerabilities ("Electron version … is EOL")
    # once a major leaves the support window, then refuses to evaluate it.
    # Removed majors stay as `throw` aliases (`electron_42 has been removed`).
    # `builtins.hasAttr` is still true for those, and reading `.meta` aborts
    # the whole flake — `tryEval` skips them. `hasAttr` has to run first:
    # `tryEval` does not catch a missing attribute, and `or []` would treat
    # a missing major as vulnerability-free. Take the newest major that still
    # evaluates with an empty vulnerability list. Keep apps/desktop's
    # `electron` dependency on that same major so Windows installers match.
    electron = let
      names = map (n: "electron_${toString n}") (pkgs.lib.range 42 60);
      present = builtins.filter (name: builtins.hasAttr name pkgs) names;
      isAllowed = name: let
        result = builtins.tryEval (pkgs.${name}.meta.knownVulnerabilities or []);
      in
        result.success && result.value == [];
      allowed = builtins.filter isAllowed present;
    in
      if allowed != []
      then pkgs.${pkgs.lib.last allowed}
      else pkgs.electron;

    # After changing bun.lock, rebuild once, then paste the printed sha256 here:
    #   nix build .#roxysu-from-source
    bunDepsHash = "sha256-ZjIRTZ6wv4lsoJicmI47+r6wWHhC871un6M2fT2TjXY=";

    resourcesRoot =
      if builtins.pathExists (linux-resources + "/roxysu")
      then linux-resources + "/roxysu"
      else linux-resources;

    resourcesVersion = let
      manifestPath = resourcesRoot + "/resources/manifest.json";
      pkgPath = resourcesRoot + "/package.json";
    in
      if builtins.pathExists manifestPath
      then (builtins.fromJSON (builtins.readFile manifestPath)).version
      else if builtins.pathExists pkgPath
      then (builtins.fromJSON (builtins.readFile pkgPath)).version
      else "0.0.0";

    roxysuFromSource = pkgs.callPackage ./nix/package.nix {
      inherit electron bunDepsHash overlayBin;
      nodejs_24 = pkgs.nodejs_24;
    };

    # In-game overlay host (Rust). Bundled as resources/overlay/roxysu-overlay.
    overlayBin = pkgs.callPackage ./nix/overlay-rs.nix {
      version = resourcesVersion;
    };

    roxysuPrebuilt = pkgs.callPackage ./nix/prebuilt.nix {
      inherit electron overlayBin;
      src = resourcesRoot;
      version = resourcesVersion;
      nodejs_22 = pkgs.nodejs_22;
    };

    # Default: prebuilt (fast). From-source remains available for hacking the package.
    roxysu = roxysuPrebuilt;
  in {
    packages.${system} = {
      default = roxysu;
      inherit roxysu;
      roxysu-prebuilt = roxysuPrebuilt;
      roxysu-from-source = roxysuFromSource;
      roxysu-overlay = overlayBin;
      roxysu-overlay-rs = overlayBin;
    };

    apps.${system}.default = {
      type = "app";
      program = "${roxysu}/bin/roxysu";
    };

    # NixOS: programs.roxysu.enable = true;
    #   imports = [ inputs.roxysu.nixosModules.default ];
    nixosModules.default = import ./nix/module.nix {inherit self;};
    nixosModules.roxysu = self.nixosModules.default;

    # nix develop — toolchain for hacking (Bun server + Electron smoke + GPUIX play).
    # nix build / nix run / nix profile install — packaged desktop app (prebuilt).
    # Refresh a github:Yon-Luc/Roxysu input: nix flake update --refresh
    # From GitHub (once pushed): nix run github:Yon-Luc/Roxysu
    # Install into PATH + app menu: nix profile install github:Yon-Luc/Roxysu
    #   or on NixOS: programs.roxysu.enable (see nixosModules above).
    devShells.${system}.default = pkgs.mkShell {
      # GTK/webkit/layer-shell: builds apps/overlay-rs. gpuixRuntimeDeps: dlopen for apps/play
      # and apps/play-rune (wgpu / winit Wayland+Vulkan).
      buildInputs =
        [
          pkgs.bun
          pkgs.nodejs_24
          pkgs.dotnet-sdk_8
          electron
          pkgs.gtk4
          pkgs.gtk4-layer-shell
          pkgs.webkitgtk_6_0
          pkgs.wayland
          pkgs.wayland-protocols
          pkgs.libxkbcommon
          pkgs.vulkan-loader
          pkgs.shaderc
          pkgs.zenity
          pkgs.rustc
          pkgs.cargo
          pkgs.rustfmt
          pkgs.clippy
          pkgs.fontconfig
          pkgs.pkg-config
        ]
        ++ nativeDeps
        ++ gpuixRuntimeDeps;

      # Fallback build toolchain for node-gyp, in case a package's
      # prebuilt binary doesn't match the installed Node/Bun ABI.
      # Also used by gtk-rs / webkit6-sys pkg-config + bindgen.
      nativeBuildInputs = with pkgs; [
        python3
        gcc
        gnumake
        pkg-config
        # webkit6-sys / gtk4-sys may need clang for bindgen
        clang
        libclang
      ];

      NIX_LD = "${pkgs.stdenv.cc.libc}/lib/ld-linux-x86-64.so.2";
      NIX_LD_LIBRARY_PATH = runtimeLibraryPath;
      # Bun/napi dlopen does not consult NIX_LD alone — export LD_LIBRARY_PATH too.
      LD_LIBRARY_PATH = runtimeLibraryPath;
      # libxkbcommon defaults to /usr/share/X11/xkb (missing on NixOS).
      XKB_CONFIG_ROOT = "/etc/X11/xkb";

      # Skip npm's Electron binary download. Prefer the nixpkgs *wrapper*
      # via PATH / ELECTRON_PATH — do not point tools at libexec directly.
      ELECTRON_SKIP_BINARY_DOWNLOAD = "1";
      ELECTRON_PATH = "${electron}/bin/electron";

      shellHook = ''
        echo "Roxysu dev shell — bun $(bun --version), node $(node --version), electron $(electron --version), dotnet $(dotnet --version)"
        echo "Packaged app (prebuilt ${resourcesVersion}): nix build .#roxysu && nix run .#roxysu"
        echo "Refresh a github:Yon-Luc/Roxysu input: nix flake update --refresh"
        echo "From-source fallback: nix build .#roxysu-from-source"
        echo "Roxysu Play (GPUIX): bun run play"
        echo "Roxysu Play Rune prototype: bun run play:rune"
      '';
    };
  };
}
