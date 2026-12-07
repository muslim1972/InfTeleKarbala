import React, { createContext, useContext, useState, useEffect } from 'react';
import { useAuth } from './AuthContext';
import { supabase } from '../lib/supabase';

import { GOVERNORATES, DEFAULT_GOVERNORATE } from '../constants/governorates';
import { getOrFetchStaticCache } from '../utils/staticDataCache';

interface GovernorateContextType {
    activeGovernorate: string;
    setActiveGovernorate: (gov: string) => void;
    availableGovernorates: { id: string; name: string; isActive: boolean }[];
    canChangeGovernorate: boolean;
}

const GovernorateContext = createContext<GovernorateContextType>({
    activeGovernorate: DEFAULT_GOVERNORATE,
    setActiveGovernorate: () => {},
    availableGovernorates: [],
    canChangeGovernorate: false,
});

export const GovernorateProvider = ({ children }: { children: React.ReactNode }) => {
    const { user } = useAuth();
    
    // Developer can change it (strictly developer / user Muslim). Others are locked to their profile's governorate.
    const canChangeGovernorate = user?.admin_role === 'developer' || user?.username === 'مسلم';

    const [availableGovernorates, setAvailableGovernorates] = useState<{ id: string; name: string; isActive: boolean }[]>(
        () => GOVERNORATES.map(g => ({
            id: g.id,
            name: g.name,
            isActive: g.id === 'karbala' || g.id === 'babil'
        }))
    );

    // State for the active governorate
    const [activeGovernorate, setInternalActiveGovernorate] = useState<string>(() => {
        if (typeof window === 'undefined') return DEFAULT_GOVERNORATE;
        // 1. If user is logged in and CANNOT change it, lock to their profile
        if (user && !canChangeGovernorate && user.governorate) {
            return user.governorate;
        }
        // 2. Check session storage or local storage
        const stored = sessionStorage.getItem('selectedGovernorate') || localStorage.getItem('last_active_governorate');
        if (stored) return stored;
        // 3. If visitor with no previous selection, start empty to show governorate picker
        if (!user) {
            return '';
        }
        return user?.governorate || DEFAULT_GOVERNORATE;
    });

    // Sync when user changes
    useEffect(() => {
        if (user) {
            if (!canChangeGovernorate && user.governorate) {
                setInternalActiveGovernorate(user.governorate);
                sessionStorage.setItem('selectedGovernorate', user.governorate);
                localStorage.setItem('last_active_governorate', user.governorate);
            } else if (canChangeGovernorate) {
                // If developer just logged in, ensure we keep whatever they had, or default to their profile or default gov
                const stored = sessionStorage.getItem('selectedGovernorate') || localStorage.getItem('last_active_governorate');
                if (!stored && user.governorate) {
                    setInternalActiveGovernorate(user.governorate);
                    sessionStorage.setItem('selectedGovernorate', user.governorate);
                    localStorage.setItem('last_active_governorate', user.governorate);
                }
            }
        }
    }, [user, canChangeGovernorate]);

    // Fetch available cards for the switcher UI (كاش محلي 60 دقيقة لمنع ضرب DB في ذروة البصمة — OPS-05)
    useEffect(() => {
        let isMounted = true;
        getOrFetchStaticCache('governorate_cards_v1', 60 * 60 * 1000, async () => {
            const { data, error } = await supabase.from('governorate_cards').select('id, is_active, name');
            if (error) throw error;
            return data || [];
        })
            .then((data) => {
                if (isMounted && Array.isArray(data)) {
                    const activeMap = new Map(data.map((d: any) => [d.id, d.is_active]));
                    setAvailableGovernorates(GOVERNORATES.map(g => ({
                        id: g.id,
                        name: g.name,
                        isActive: activeMap.has(g.id) ? !!activeMap.get(g.id) : (g.id === 'karbala' || g.id === 'babil')
                    })));
                }
            })
            .catch((err: unknown) => console.warn('Failed to fetch governorates:', err));

        return () => { isMounted = false; };
    }, []);

    const setActiveGovernorate = (gov: string) => {
        if (!user || canChangeGovernorate || gov === '') {
            setInternalActiveGovernorate(gov);
            if (gov) {
                sessionStorage.setItem('selectedGovernorate', gov);
                localStorage.setItem('last_active_governorate', gov);
            } else {
                sessionStorage.removeItem('selectedGovernorate');
                localStorage.removeItem('last_active_governorate');
            }
        } else {
            console.warn('Unauthorized attempt to change governorate.');
        }
    };

    return (
        <GovernorateContext.Provider value={{ activeGovernorate, setActiveGovernorate, availableGovernorates, canChangeGovernorate }}>
            {children}
        </GovernorateContext.Provider>
    );
};

export const useGovernorate = () => useContext(GovernorateContext);
