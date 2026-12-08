const { Project, Budget, Actual, Trx } = require('../../model/index')
const AppError = require('../../util/appError')

const LIST_FIELDS = 'code name active done typ tags stDate enDate client info updatedAt year lTrx'

const groupedCounts = (Model) => Model.aggregate([
    {
        $group: {
            _id: '$project',
            total: { $sum: 1 },
            done: { $sum: { $cond: ['$done', 1, 0] } }
        }
    }
])

const toCountMap = (rows) => new Map(
    rows
        .filter(row => row._id)
        .map(row => [row._id.toString(), { done: row.done, total: row.total }])
)

const zeroCount = () => ({ done: 0, total: 0 })

const getAllProject = async (request, reply) => {
    try {
        const [projects, budgetRows, actualRows, trxRows] = await Promise.all([
            Project.find({})
                .select(LIST_FIELDS)
                .sort({ stDate: 1 })
                .populate({ path: 'lTrx', select: '_id name' })
                .lean(),
            groupedCounts(Budget),
            groupedCounts(Actual),
            groupedCounts(Trx)
        ])

        const budgetCounts = toCountMap(budgetRows)
        const actualCounts = toCountMap(actualRows)
        const trxCounts = toCountMap(trxRows)

        const pyd = projects.map(project => {
            const id = project._id.toString()
            return {
                ...project,
                _id: id,
                lTrx: (project.lTrx || [])
                    .filter(trx => trx && trx._id)
                    .map(trx => ({
                        _id: trx._id.toString(),
                        name: trx.name
                    })),
                stats: {
                    budget: budgetCounts.get(id) || zeroCount(),
                    actual: actualCounts.get(id) || zeroCount(),
                    trx: trxCounts.get(id) || zeroCount()
                }
            }
        })

        return {
            success: true,
            pyd
        }
    } catch (error) {
        console.log(error)
        throw new AppError('Failed to fetch projects', 500)
    }
}

module.exports = getAllProject
