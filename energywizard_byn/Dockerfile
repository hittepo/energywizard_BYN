FROM node:22-alpine AS charts
WORKDIR /charts
RUN npm install --ignore-scripts --no-audit --no-fund echarts@5.6.0 \
    && mkdir -p /licenses/echarts /licenses/zrender \
    && cp node_modules/echarts/LICENSE* /licenses/echarts/ \
    && cp node_modules/zrender/LICENSE* /licenses/zrender/ \
    && find node_modules/echarts -maxdepth 1 -name 'NOTICE*' -exec cp {} /licenses/echarts/ \;

FROM python:3.11-slim-trixie
ENV PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    EW_LOCAL_ONLY=1 EW_BYN_ADDON=1 EW_PLANNER_MODE=local SHADOW_MODE=true \
    POSTGRES_HOST=127.0.0.1 POSTGRES_USER=smartbox POSTGRES_DB=smartbox \
    HOUSE_CONFIG_PATH=/config/house_config.yaml HOUSE_CONFIG_WRITABLE=1 \
    EW_SETTINGS_PATH=/data/energywizard.json EWAPP_URL=http://127.0.0.1:8502 \
    PRICE_SOURCE=ha_nordpool PRICE_AREA=SE4 PRICE_INCLUDES_VAT=false \
    OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
RUN apt-get update && apt-get install -y --no-install-recommends postgresql postgresql-contrib libgomp1 tzdata util-linux \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /byn/
RUN pip install --no-cache-dir --only-binary=:all: -r /byn/requirements.txt
ADD source.tar.gz /
RUN sed -i -e '/fonts.googleapis.com/d' -e '/fonts.gstatic.com/d' \
    -e 's|https://cdn.jsdelivr.net/npm/echarts@5/dist/echarts.min.js|static/echarts.min.js|' \
    -e 's|<title>EnergyWizard</title>|<title>EnergyWizard BYN</title>|' \
    /webdashboard/static/index.html
COPY --from=charts /charts/node_modules/echarts/dist/echarts.min.js /webdashboard/static/
COPY --from=charts /licenses/ /webdashboard/static/licenses/
COPY byn_profile.py runtime_byn.py run.sh /byn/
RUN cd /ewapp && python make_icons.py && sed -i 's/\r$//' /byn/run.sh
WORKDIR /smartbox
CMD ["/bin/bash", "/byn/run.sh"]
