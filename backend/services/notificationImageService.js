const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');
const satori = require('satori').default;
const { uploadImage } = require('./cloudinaryService');

const WIDTH = 1200;
const HEIGHT = 600;
const TYPES = new Set(['streak-risk', 'milestone', 'recap']);

const logoSvg = fs.readFileSync(
  path.join(__dirname, '..', 'assets', 'krios-mark.svg'),
  'utf8',
);
const logoDataUri = `data:image/svg+xml;base64,${Buffer.from(logoSvg).toString('base64')}`;

let fonts;

function node(type, props = {}, ...children) {
  return {
    type,
    props: {
      ...props,
      children: children.length <= 1 ? children[0] : children,
    },
  };
}

function getFonts() {
  if (!fonts) {
    fonts = [
      { name: 'Inter', weight: 400, style: 'normal', file: 'inter-latin-400-normal.woff' },
      { name: 'Inter', weight: 600, style: 'normal', file: 'inter-latin-600-normal.woff' },
      { name: 'Inter', weight: 700, style: 'normal', file: 'inter-latin-700-normal.woff' },
    ].map(({ file, ...font }) => ({
      ...font,
      data: fs.readFileSync(require.resolve(`@fontsource/inter/files/${file}`)),
    }));
  }
  return fonts;
}

function safeText(value, fallback, maxLength = 48) {
  const text = typeof value === 'string' ? value.trim() : '';
  return (text || fallback).slice(0, maxLength);
}

function safeNumber(value, max = 9999) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(max, Math.round(number)));
}

function normalizeInput(input = {}) {
  const type = TYPES.has(input.type) ? input.type : null;
  if (!type) throw new Error('Unsupported notification image type');

  return {
    type,
    name: safeText(input.name, 'Krios member', 32),
    streak: safeNumber(input.streak),
    completed: safeNumber(input.completed, 999),
    total: safeNumber(input.total, 999),
  };
}

function getCardContent(data) {
  if (data.type === 'streak-risk') {
    return {
      eyebrow: 'STREAK AT RISK',
      title: 'The stars are about to go dark',
      detail: `${data.name}, one task keeps your ${data.streak}-day streak alive.`,
      metric: String(data.streak),
      metricLabel: 'DAY STREAK',
      accent: '#FF9D57',
      accentSoft: '#6B3522',
      gradient: 'linear-gradient(135deg, #171018 0%, #160D0A 55%, #32170D 100%)',
      litDays: 6,
    };
  }

  if (data.type === 'milestone') {
    return {
      eyebrow: 'NEW ORBIT REACHED',
      title: `${data.streak} days, still shining`,
      detail: `${data.name}, your consistency just lit another constellation.`,
      metric: String(data.streak),
      metricLabel: 'DAY STREAK',
      accent: '#FF76D6',
      accentSoft: '#63316A',
      gradient: 'linear-gradient(135deg, #100C24 0%, #211046 52%, #3B123D 100%)',
      litDays: 7,
    };
  }

  const progress = data.total > 0
    ? `${data.completed} of ${data.total} planned tasks are complete.`
    : `${data.completed} tasks moved your week forward.`;
  return {
    eyebrow: 'WEEKLY ORBIT',
    title: 'Your week, mapped in the stars',
    detail: `${data.name}, ${progress}`,
    metric: String(data.completed),
    metricLabel: 'TASKS DONE',
    accent: '#54E5FF',
    accentSoft: '#254D74',
    gradient: 'linear-gradient(135deg, #080C1F 0%, #151440 55%, #192C4F 100%)',
    litDays: Math.min(7, data.completed),
  };
}

function buildConstellation(content) {
  const points = Array.from({ length: 7 }, (_, index) => {
    const active = index < content.litDays;
    return node('div', {
      key: `star-${index}`,
      style: {
        display: 'flex',
        alignItems: 'center',
      },
    },
    index > 0 ? node('div', {
      style: {
        width: 31,
        height: 2,
        backgroundColor: active ? content.accentSoft : '#25283D',
      },
    }) : null,
    node('div', {
      style: {
        width: active ? 22 : 15,
        height: active ? 22 : 15,
        borderRadius: 999,
        backgroundColor: active ? content.accent : '#36394C',
        border: `3px solid ${active ? '#FFFFFF' : '#56596B'}`,
        opacity: active ? 1 : 0.5,
      },
    }));
  });

  return node('div', {
    style: {
      display: 'flex',
      alignItems: 'center',
      marginTop: 28,
    },
  }, ...points);
}

function buildCard(data) {
  const content = getCardContent(data);

  return node('div', {
    style: {
      width: '100%',
      height: '100%',
      display: 'flex',
      position: 'relative',
      overflow: 'hidden',
      padding: '54px 62px',
      color: '#FFFFFF',
      backgroundImage: content.gradient,
      fontFamily: 'Inter',
    },
  },
  node('div', {
    style: {
      position: 'absolute',
      width: 430,
      height: 430,
      borderRadius: 999,
      right: -145,
      top: -205,
      backgroundColor: content.accent,
      opacity: 0.12,
    },
  }),
  node('div', {
    style: {
      position: 'absolute',
      width: 260,
      height: 260,
      borderRadius: 999,
      left: 360,
      bottom: -190,
      backgroundColor: '#6047FF',
      opacity: 0.13,
    },
  }),
  node('div', {
    style: {
      width: '62%',
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      zIndex: 2,
    },
  },
  node('div', { style: { display: 'flex', flexDirection: 'column' } },
    node('div', {
      style: {
        color: content.accent,
        fontSize: 22,
        fontWeight: 700,
        letterSpacing: 4,
      },
    }, content.eyebrow),
    node('div', {
      style: {
        marginTop: 19,
        maxWidth: 690,
        fontSize: 53,
        lineHeight: 1.06,
        fontWeight: 700,
        letterSpacing: -2.2,
      },
    }, content.title),
    node('div', {
      style: {
        marginTop: 22,
        maxWidth: 650,
        color: '#C7C8D8',
        fontSize: 24,
        lineHeight: 1.35,
        fontWeight: 400,
      },
    }, content.detail)),
  buildConstellation(content)),
  node('div', {
    style: {
      width: '38%',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 2,
    },
  },
  node('img', {
    src: logoDataUri,
    width: 210,
    height: 164,
    style: {
      objectFit: 'contain',
      marginBottom: -8,
    },
  }),
  node('div', {
    style: {
      display: 'flex',
      alignItems: 'baseline',
      color: content.accent,
      fontSize: 124,
      lineHeight: 1,
      fontWeight: 700,
      letterSpacing: -7,
    },
  }, content.metric),
  node('div', {
    style: {
      marginTop: 8,
      color: '#D8D9E5',
      fontSize: 20,
      fontWeight: 600,
      letterSpacing: 4,
    },
  }, content.metricLabel)));
}

async function renderNotificationImage(input) {
  const data = normalizeInput(input);
  const svg = await satori(buildCard(data), {
    width: WIDTH,
    height: HEIGHT,
    fonts: getFonts(),
  });
  const png = new Resvg(svg, {
    fitTo: { mode: 'width', value: WIDTH },
  }).render().asPng();
  return Buffer.from(png);
}

async function createNotificationImage(input) {
  const data = normalizeInput(input);
  const png = await renderNotificationImage(data);
  const digest = crypto
    .createHash('sha256')
    .update(JSON.stringify(data))
    .digest('hex')
    .slice(0, 20);

  return uploadImage(png, 'krios/notifications', {
    mimeType: 'image/png',
    publicId: `${data.type}-${digest}`,
    overwrite: true,
  });
}

module.exports = {
  createNotificationImage,
  renderNotificationImage,
};
