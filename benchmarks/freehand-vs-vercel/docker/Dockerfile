FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
ENV DISPLAY=:99

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    bc \
    build-essential \
    ca-certificates \
    curl \
    fonts-dejavu-core \
    git \
    imagemagick \
    jq \
    novnc \
    openbox \
    procps \
    python3 \
    python3-pil \
    python3-pil.imagetk \
    python3-tk \
    ripgrep \
    scrot \
    sqlite3 \
    unzip \
    websockify \
    x11-utils \
    x11vnc \
    xclip \
    xdotool \
    xvfb \
    zip \
  && rm -rf /var/lib/apt/lists/*

# Install Chromium cleanly (Ubuntu 24.04 chromium-browser is a snap shim; install Debian/Playwright chromium or google-chrome)
RUN apt-get update && apt-get install -y --no-install-recommends \
    wget gnupg2 \
  && wget -q -O /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
  && apt-get install -y --no-install-recommends /tmp/chrome.deb \
  && rm -f /tmp/chrome.deb \
  && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /workspace /session
WORKDIR /workspace

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
