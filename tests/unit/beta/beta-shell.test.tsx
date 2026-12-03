import { useEffect } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BetaAppShell } from '@/beta/BetaAppShell';
const layout=vi.hoisted(()=>({desktop:false}));
vi.mock('@/ui/app/hooks/useIsDesktop',()=>({useIsDesktop:()=>layout.desktop}));

describe('Beta shell workspace ownership',()=>{
  it('uses the immersive now shell without the old chrome and keeps the draft mounted',()=>{
    layout.desktop=true; localStorage.clear();
    const props={section:'now' as const,onSectionChange:vi.fn(),profileName:'P',onProfileClick:vi.fn(),sync:<p>同步</p>,settings:<p>设置</p>};
    const {rerender}=render(<BetaAppShell {...props} now={<textarea aria-label="brand draft" defaultValue="kept"/>}/>);
    const editor=screen.getByRole('textbox',{name:'brand draft'});
    expect(document.querySelector('[data-beta-now-shell]')).toBeInTheDocument();
    expect(screen.queryByTestId('desktop-sidebar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-bottom-tab')).not.toBeInTheDocument();
    fireEvent.change(editor,{target:{value:'still mine'}});
    rerender(<BetaAppShell {...props} section="settings" now={<textarea aria-label="brand draft" defaultValue="kept"/>}/>);
    expect(screen.getByTestId('desktop-sidebar')).toBeInTheDocument();
    expect(screen.getAllByTestId('desktop-sidebar-toggle')).toHaveLength(1);
    expect(screen.getByRole('textbox',{name:'brand draft',hidden:true})).toBe(editor);
    expect(editor).toHaveValue('still mine');
  });
  it('moves one mounted workspace between the immersive now page and the actual shells',()=>{
    layout.desktop=false;const mounted=vi.fn();const closed=vi.fn();
    function Workspace(){useEffect(()=>{mounted();return closed;},[]);return <textarea aria-label="owned draft" defaultValue="kept"/>;}
    const props={section:'now' as const,onSectionChange:vi.fn(),profileName:'P',onProfileClick:vi.fn(),sync:<p>同步</p>,settings:<p>设置</p>};
    const {rerender}=render(<BetaAppShell {...props} now={<Workspace/>}/>);
    const input=screen.getByRole('textbox',{name:'owned draft'});fireEvent.change(input,{target:{value:'same owner'}});
    expect(document.querySelector('[data-beta-now-shell]')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-bottom-tab')).not.toBeInTheDocument();
    rerender(<BetaAppShell {...props} section="settings" now={<Workspace/>}/>);
    expect(screen.getByTestId('mobile-bottom-tab')).toBeInTheDocument();
    expect(screen.getByRole('textbox',{name:'owned draft',hidden:true})).toBe(input);
    expect(input).toHaveValue('same owner');
    layout.desktop=true;rerender(<BetaAppShell {...props} section="settings" now={<Workspace/>}/>);
    expect(screen.getByTestId('desktop-sidebar')).toBeInTheDocument();
    expect(screen.getByRole('textbox',{name:'owned draft',hidden:true})).toBe(input);
    expect(mounted).toHaveBeenCalledTimes(1);expect(closed).not.toHaveBeenCalled();
  });
});
