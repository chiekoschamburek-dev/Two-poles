export interface DemoVideo {
  file: string
  source: string
  note: string
}

export const demoVideos: Partial<Record<string, DemoVideo>> = {
  '坐站训练': {
    file: 'sit-to-stand.mp4',
    source: 'https://www.pexels.com/video/3196293/',
    note: '双脚踩稳，起身后再缓慢坐下'
  },
  '站姿弯举': {
    file: 'dumbbell-curl.mp4',
    source: 'https://www.pexels.com/video/6547801/',
    note: '上臂贴近身体，缓慢屈肘'
  }
}
