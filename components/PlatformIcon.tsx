
import React from 'react';
import { Platform } from '../types';

const PlatformIcon: React.FC<{ platform: Platform; className?: string }> = ({ platform, className = "w-5 h-5" }) => {
  switch (platform) {
    case 'bilibili':
      return <div className={`${className} bg-[#006C5E] rounded-full flex items-center justify-center text-[10px] text-white font-bold shadow-sm`}>B</div>;
    case 'youtube':
      return <div className={`${className} bg-[#D2FF6C] rounded-full flex items-center justify-center text-[10px] text-white font-bold shadow-sm`}>Y</div>;
    default:
      return <div className={`${className} bg-[#006C5E] rounded-full flex items-center justify-center text-[10px] text-[#D2FF6C] font-bold shadow-sm`}>?</div>;
  }
};

export default PlatformIcon;


