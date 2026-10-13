import React, { createContext, useContext } from 'react';

interface HomeDateContextValue {
  selectedDate: Date;
  setSelectedDate: (date: Date) => void;
}

export const HomeDateContext = createContext<HomeDateContextValue>({
  selectedDate: new Date(),
  setSelectedDate: () => {},
});

export function useHomeDate() {
  return useContext(HomeDateContext);
}

export default HomeDateContext;
