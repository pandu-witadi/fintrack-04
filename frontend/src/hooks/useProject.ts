// 
import { useState, useEffect } from 'react';
import { projectService, Project } from '../services/projectService';

const withCounts = (project: Project) => ({
    ...project,
    budgetCount: project.stats?.budget.total ?? project.lBudget?.length ?? 0,
    actualCount: project.stats?.actual.total ?? project.lActual?.length ?? 0,
    trxCount: project.stats?.trx.total ?? project.lTrx?.length ?? 0
});


export const useProject = () => {
    const [projects, setAllProject] = useState<Project[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const fetchAllProject = async () => {
        try {
            setLoading(true);
            const data = await projectService.getAllProject();
            setAllProject(data.map(withCounts));
            setError(null);
        } catch (err) {
            setError('Failed to fetch projects');
            console.error(err);
        } finally {
            setLoading(false);
        }
    };

    const fetchProjectById = async (id: string) => {
        try {
            setLoading(true);
            const project = await projectService.getProjectById(id);
            const projectWithCounts = withCounts(project);

            // Update the projects array with the fetched project
            setAllProject(prev => {
                const existingIndex = prev.findIndex(p => p._id === id);
                if (existingIndex >= 0) {
                    // Replace existing project
                    const updated = [...prev];
                    updated[existingIndex] = projectWithCounts;
                    return updated;
                } else {
                    // Add new project
                    return [...prev, projectWithCounts];
                }
            });

            setError(null);
            return projectWithCounts;
        } catch (err) {
            setError('Failed to fetch project');
            console.error(err);
            throw err;
        } finally {
            setLoading(false);
        }
    };

    const runFinance = async (id: string) => {
        try {
            const updatedProject = await projectService.runFinance(id);
            const projectWithCounts = withCounts(updatedProject);

            // Update the projects array with the updated project
            setAllProject(prev => {
                const existingIndex = prev.findIndex(p => p._id === id);
                if (existingIndex >= 0) {
                    // Replace existing project
                    const updated = [...prev];
                    updated[existingIndex] = projectWithCounts;
                    return updated;
                } else {
                    // Add new project
                    return [...prev, projectWithCounts];
                }
            });

            return projectWithCounts;
        } catch (err) {
            setError('Failed to calculate finance');
            console.error(err);
            throw err;
        }
    };

    const createProject = async (projectData: Omit<Project, '_id' | 'createdAt' | 'updatedAt' | 'updatedBy' | 'lBudget' | 'lActual' | 'lTrx' |  'info'>) => {
        try {
            const newProject = await projectService.createProject(projectData);
            const projectWithCounts = withCounts(newProject);
            setAllProject(prev => [projectWithCounts, ...prev]);
            return projectWithCounts;
        } catch (err) {
            setError('Failed to create project');
            console.error(err);
            throw err;
        }
    };

    const updateProject = async (id: string, projectData: Partial<Omit<Project, '_id' | 'createdAt' | 'updatedAt' | 'updatedBy' | 'lBudget' | 'lActual' | 'lTrx' |  'info'>>) => {
        try {
            const updatedProject = await projectService.updateProject(id, projectData);
            const projectWithCounts = withCounts(updatedProject);
            setAllProject(prev => prev.map(project => project._id === id ? projectWithCounts : project));
            return projectWithCounts;
        } catch (err) {
            setError('Failed to update project');
            console.error(err);
            throw err;
        }
    };

    const deleteProject = async (id: string) => {
        try {
            await projectService.deleteProject(id);
            setAllProject(prev => prev.filter(project => project._id !== id));
        } catch (err) {
            setError('Failed to delete project');
            console.error(err);
            throw err;
        }
    };

    useEffect(() => {
        fetchAllProject();
    }, []);

    return {
        projects,
        loading,
        error,
        fetchAllProject,
        fetchProjectById,
        runFinance,
        createProject,
        updateProject,
        deleteProject
    };
};